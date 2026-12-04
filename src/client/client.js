(() => {
  // src/client/board-order.js
  var boardScopes = ["active", "archived"];
  var BoardOrder = class {
    #storage;
    #key;
    #orders = { active: [], archived: [] };
    #lastStored = { active: null, archived: null };
    #listeners = /* @__PURE__ */ new Set();
    #revision = 0;
    #events;
    constructor(storage, key, events) {
      this.#storage = storage;
      this.#key = key;
      this.#events = events;
      this.#syncFromStorage(boardScopes);
    }
    #syncFromStorage(scopes) {
      let changed = false;
      for (const scope of scopes) {
        try {
          const raw = this.#storage?.getItem(this.#key + "." + scope) ?? null;
          if (raw === this.#lastStored[scope]) continue;
          const ids = JSON.parse(raw ?? "null");
          this.#orders[scope] = Array.isArray(ids) ? [...new Set(ids.filter((id) => typeof id === "string"))] : [];
          this.#lastStored[scope] = raw;
          changed = true;
        } catch {
        }
      }
      if (changed) this.#notify();
    }
    #refresh = (event) => {
      if (event.storageArea !== this.#storage) return;
      const scopes = boardScopes.filter((scope) => !event.key || event.key === this.#key + "." + scope);
      this.#syncFromStorage(scopes);
    };
    #notify() {
      this.#revision++;
      for (const listener of this.#listeners) listener();
    }
    getSnapshot = () => this.#revision;
    subscribe = (listener) => {
      if (!this.#listeners.size) {
        this.#events?.addEventListener("storage", this.#refresh);
        this.#syncFromStorage(boardScopes);
      }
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
      const sourceIndex = visibleIds.indexOf(id);
      const targetIndex = visibleIds.indexOf(targetId);
      if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex || !cards.length) return false;
      const reordered = [...visibleIds];
      reordered.splice(sourceIndex, 1);
      reordered.splice(targetIndex, 0, id);
      const visible = new Set(visibleIds);
      let nextVisible = 0;
      const scope = cards[0].status;
      this.#orders[scope] = this.arrange(cards).map((card) => visible.has(card.id) ? reordered[nextVisible++] : card.id);
      try {
        if (this.#storage) {
          const raw = JSON.stringify(this.#orders[scope]);
          this.#storage.setItem(this.#key + "." + scope, raw);
          this.#lastStored[scope] = raw;
        }
      } catch {
      }
      this.#notify();
      return true;
    }
  };

  // src/client/card-drag.js
  function startCardDrag(event, handle, onDrop) {
    if (!event.isPrimary || event.button !== 0) return;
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
    function useArrangement(listedCards, visibleCards, layout2) {
      const revision = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const orderedCards = React.useMemo(() => store.arrange(visibleCards), [visibleCards, revision]);
      const ids = React.useMemo(() => orderedCards.map((card) => card.id), [orderedCards]);
      const gesture = React.useRef(null);
      React.useEffect(() => () => gesture.current?.(), [layout2, ids.join("|")]);
      function findHandle(event) {
        const handle = event.target.closest(".cb-note-head > .cb-drag-handle");
        const card = handle?.parentElement.parentElement;
        return card?.parentElement === event.currentTarget && card.hasAttribute("data-cb-card") ? { handle, id: card.dataset.cbCard } : null;
      }
      const listProps = {
        "data-cb-arrangement": "",
        onPointerDown(event) {
          if (!event.isPrimary || event.button !== 0) return;
          const grip = findHandle(event);
          if (!grip) return;
          gesture.current?.();
          gesture.current = startCardDrag(event, grip.handle, (target) => store.move(listedCards, ids, grip.id, target));
        },
        onKeyDown(event) {
          const grip = findHandle(event);
          if (!grip) return;
          const { id } = grip;
          const at = ids.indexOf(id);
          const positions = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: ids.length - 1 };
          if (!Object.hasOwn(positions, event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          store.move(listedCards, ids, id, ids[positions[event.key]]);
        }
      };
      return { orderedCards, listProps };
    }
    function DragHandle({ label, canvas }) {
      const h = React.createElement;
      return h("button", {
        type: "button",
        className: "cb-drag-handle",
        "aria-label": label,
        title: label,
        "aria-keyshortcuts": canvas ? "ArrowUp ArrowDown ArrowLeft ArrowRight" : "ArrowUp ArrowDown ArrowLeft ArrowRight Home End"
      }, h(
        "svg",
        { width: 14, height: 18, viewBox: "0 0 14 18", fill: "currentColor", "aria-hidden": "true" },
        [4, 9, 14].flatMap((y) => [4, 10].map((x) => h("circle", { key: x + "-" + y, cx: x, cy: y, r: 1.4 })))
      ));
    }
    return { useArrangement, DragHandle };
  }

  // src/shared/protocol.js
  var KINDS = ["idea", "reminder", "reference"];
  var MAX_TITLE = 200;
  var MAX_BODY = 4e3;
  var MAX_MESSAGE = 4e3;
  var MAX_THREAD_TITLE = 120;
  var BOARD_WAIT_SECONDS = 8;
  var BOARD_SYNC_VERSION = "1";
  var BOARD_SYNC_HEADERS = {
    mode: "x-cardbench-sync",
    cursor: "x-cardbench-cursor",
    from: "x-cardbench-from"
  };
  var ROUTES = {
    cards: "/api/cardbench/cards",
    dispatch: "/api/cardbench/dispatch",
    discuss: "/api/cardbench/discuss",
    latestTurn: "/api/cardbench/latest-turn",
    releaseVersions: "/api/cardbench/release-versions",
    releasePackage: "/api/cardbench/release-package",
    releaseInstall: "/api/cardbench/release-install"
  };

  // src/client/transport.js
  function isTextRecord(record) {
    return Number.isSafeInteger(record?.seq) && typeof record.text === "string";
  }
  function isTurnHistory(data) {
    if (data?.ok !== true) return false;
    if (data.state === "unbound") return true;
    if (!Number.isSafeInteger(data.cursor) || data.cursor < -1) return false;
    if (data.state === "empty") return true;
    const turn = data.turn;
    return data.state === "turn" && Number.isSafeInteger(turn?.number) && Number.isSafeInteger(turn.startSeq) && Array.isArray(turn.questions) && turn.questions.every(isTextRecord) && (turn.answer === null || isTextRecord(turn.answer)) && (turn.endReason === null || typeof turn.endReason === "string");
  }
  function createTransport(tr) {
    async function request(path, options) {
      let response;
      try {
        response = await fetch(path, options);
      } catch (error) {
        if (options?.signal?.aborted) throw error;
        const failure = new Error(tr("errNetwork"));
        failure.cause = error;
        throw failure;
      }
      return response;
    }
    async function decode(response, signal) {
      let data = null;
      try {
        data = await response.json();
      } catch (error) {
        if (signal?.aborted) throw error;
        if (response.ok) throw new Error(tr("errIncompleteResponse"));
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
    async function api(path, options) {
      return decode(await request(path, options), options?.signal);
    }
    async function readBoard(etag, signal, nativeStatusFor, watch = false, sync) {
      const deadline = globalThis.AbortSignal?.timeout(12e3);
      const readSignal = signal && deadline ? AbortSignal.any([signal, deadline]) : signal || deadline;
      const query = new URLSearchParams();
      if (nativeStatusFor) query.set("nativeStatusFor", nativeStatusFor);
      else if (sync?.since) query.set("since", sync.since);
      const path = ROUTES.cards + (query.size ? "?" + query : "");
      const headers = etag && !nativeStatusFor ? { "if-none-match": etag } : {};
      if (sync && !nativeStatusFor) headers[BOARD_SYNC_HEADERS.mode] = BOARD_SYNC_VERSION;
      const preference = "wait=" + BOARD_WAIT_SECONDS;
      if (watch) headers.prefer = preference;
      const response = await request(path, { cache: "no-store", headers, signal: readSignal });
      const live = watch && response.headers?.get("preference-applied") === preference;
      const mode = response.headers?.get(BOARD_SYNC_HEADERS.mode);
      if (mode && sync && response.ok) {
        const cursor = response.headers.get(BOARD_SYNC_HEADERS.cursor);
        const from = response.headers.get(BOARD_SYNC_HEADERS.from);
        if (!cursor || cursor.length > 256) return { invalid: true };
        if (mode === "idle") {
          return response.status === 204 && cursor === sync.since && from === null ? { mode, cursor, live } : { invalid: true };
        }
        const snapshot = mode === "snapshot" && from === null;
        const delta = mode === "delta" && from && from === sync.since && cursor !== from;
        if (response.status !== 200 || !snapshot && !delta) return { invalid: true };
        try {
          return { mode, cursor, from, data: await decode(response, readSignal), live };
        } catch (error) {
          if (readSignal?.aborted) throw error;
          return { invalid: true };
        }
      }
      if (response.status === 304) return { unchanged: true, live };
      return { data: await decode(response, readSignal), etag: response.headers?.get("etag"), live };
    }
    function messageOf(error) {
      if (error?.status === 401) return tr("errAuth");
      if (error?.code === "storage_unavailable") {
        return error?.data?.detail ? `${tr("errStorage")}：${error.data.detail}` : tr("errStorage");
      }
      if (error?.code === "stale_revision") return tr("errStale");
      return error?.message || tr("errGeneric");
    }
    async function readLatestTurn(cardId, nodeId, signal) {
      const query = new URLSearchParams({ cardId, nodeId });
      const data = await api(ROUTES.latestTurn + "?" + query, { cache: "no-store", signal });
      if (!isTurnHistory(data)) {
        const error = new Error(tr("turnInvalid"));
        error.code = "history_invalid";
        throw error;
      }
      return data;
    }
    return { api, messageOf, readBoard, readLatestTurn };
  }

  // src/client/request-id.js
  function newRequestId() {
    return Array.from(
      crypto.getRandomValues(new Uint32Array(4)),
      (word) => word.toString(16).padStart(8, "0")
    ).join("");
  }

  // src/shared/groups.js
  var DEFAULT_GROUPS = KINDS.map((id) => ({ id, name: null, rev: 1, deleted: false }));
  var ALL_GROUPS = "*";
  var MAX_GROUP_NAME = 64;
  var indexes = /* @__PURE__ */ new WeakMap();
  function findActiveGroup(groups, id) {
    let index = indexes.get(groups);
    if (!index) {
      index = new Map(groups.filter((row) => !row.deleted).map((row) => [row.id, row]));
      indexes.set(groups, index);
    }
    return index.get(id);
  }
  function cardGroupId(card, groups) {
    const id = card.groupId === void 0 ? card.kind : card.groupId;
    return findActiveGroup(groups, id)?.id ?? null;
  }

  // src/shared/thread-status.js
  function pendingThreadAction(thread) {
    return thread?.pendingAction ?? (!thread?.archivedAt && thread?.nativeArchivedAt ? "archive" : null);
  }

  // src/client/format.js
  function forkBlockReason(source, sessionArchived) {
    if (pendingThreadAction(source)) return "forkSourcePending";
    if (source?.archivedAt || sessionArchived) return "forkSourceArchived";
    return null;
  }
  function createFormatters(tr) {
    const KIND_COLORS = {
      idea: "var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))",
      reminder: "var(--dsw-alias-state-warn-primary)",
      reference: "var(--dsw-alias-state-done-primary, var(--dsw-alias-state-idle-primary))"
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
    function groupLabel(id, groups) {
      if (id === ALL_GROUPS) return tr("allGroups");
      const group = findActiveGroup(groups, id);
      return group ? group.name ?? kindLabel(group.id) : tr("ungrouped");
    }
    return { kindColor, kindLabel, groupLabel, relTime };
  }

  // src/client/archive-navigation.js
  function archiveClearedPanel(layout2, workspaces, sessionId) {
    return layout2.panelInfo.getSnapshot().activePanelId === null && workspaces.getSnapshot()?.archivedSessionIds?.includes(sessionId) === true;
  }
  function watchExternalSessionArchives(layout2, workspaces, sessions, host = globalThis.window) {
    if (!host || !layout2?.panelInfo || !workspaces?.subscribe || !sessions?.subscribe) return;
    let boardSession;
    let disposed = false;
    let queued = false;
    let suspended = false;
    let rearmTimer;
    function inspect() {
      queued = false;
      if (disposed || suspended) return;
      const panel = layout2.panelInfo.getSnapshot().activePanelId;
      if (!boardSession && panel !== "cardbench") return;
      const { byId } = sessions.getSnapshot();
      if (panel === "cardbench") {
        if (byId[boardSession]?.retainedBy?.mainView > 0) return;
        const selected = Object.values(byId).find((row) => row.retainedBy?.mainView > 0);
        boardSession = selected && workspaces.getSnapshot()?.archivedSessionIds?.includes(selected.id) === false ? selected.id : void 0;
        return;
      }
      const previous = boardSession;
      boardSession = void 0;
      if (previous && archiveClearedPanel(layout2, workspaces, previous) && !Object.values(byId).some((row) => row.retainedBy?.mainView > 0)) {
        layout2.selectPanel("cardbench");
      }
    }
    function schedule() {
      if (disposed || queued || suspended || !boardSession && layout2.panelInfo.getSnapshot().activePanelId !== "cardbench") return;
      queued = true;
      queueMicrotask(inspect);
    }
    function onPanel() {
      const panel = layout2.panelInfo.getSnapshot().activePanelId;
      if (panel !== null && panel !== "cardbench") boardSession = void 0;
      schedule();
    }
    function suspend() {
      if (!suspended && !boardSession && layout2.panelInfo.getSnapshot().activePanelId !== "cardbench") return;
      clearTimeout(rearmTimer);
      boardSession = void 0;
      suspended = true;
    }
    function resume() {
      if (!suspended && !boardSession && layout2.panelInfo.getSnapshot().activePanelId !== "cardbench") return;
      suspend();
      rearmTimer = setTimeout(() => {
        suspended = false;
        inspect();
      }, 0);
    }
    const cancelEvents = ["pointerdown", "keydown"];
    const resumeEvents = ["pointerup", "pointercancel", "keyup", "click"];
    const stop = [layout2.panelInfo.subscribe(onPanel), workspaces.subscribe(schedule), sessions.subscribe(schedule)];
    for (const event of cancelEvents) host.addEventListener(event, suspend, true);
    for (const event of resumeEvents) host.addEventListener(event, resume, true);
    host.addEventListener("blur", suspend);
    host.addEventListener("pagehide", suspend);
    host.addEventListener("focus", resume);
    inspect();
    return () => {
      disposed = true;
      clearTimeout(rearmTimer);
      for (const unsubscribe of stop) unsubscribe();
      for (const event of cancelEvents) host.removeEventListener(event, suspend, true);
      for (const event of resumeEvents) host.removeEventListener(event, resume, true);
      host.removeEventListener("blur", suspend);
      host.removeEventListener("pagehide", suspend);
      host.removeEventListener("focus", resume);
    };
  }
  var archiveNavigation = /* @__PURE__ */ new WeakMap();
  function stopArchiveNavigation(services) {
    for (const stop of archiveNavigation.get(services) ?? []) stop();
  }
  function keepBoardOnArchive(services, sessionIds, host = globalThis.window) {
    const layout2 = services.layout;
    const workspaces = services.workspaces?.list;
    if (!host || !sessionIds.length || layout2?.panelInfo?.getSnapshot().activePanelId !== "cardbench" || !workspaces) return;
    const byId = services.sessions?.list?.getSnapshot()?.byId;
    const current = sessionIds.find((id) => byId?.[id]?.retainedBy?.mainView > 0);
    if (!current || workspaces.getSnapshot()?.archivedSessionIds?.includes(current) !== false) return;
    let watching = true;
    const active = archiveNavigation.get(services) ?? /* @__PURE__ */ new Set();
    archiveNavigation.set(services, active);
    active.add(stop);
    const inputs = ["pointerdown", "keydown", "pagehide"];
    const disposers = [];
    function stop() {
      if (!watching) return;
      watching = false;
      active.delete(stop);
      if (!active.size) archiveNavigation.delete(services);
      for (const dispose of disposers.splice(0)) dispose();
      for (const input of inputs) host.removeEventListener(input, stop, true);
      host.removeEventListener("blur", stop);
    }
    function check() {
      if (!watching) return;
      if (services.layout !== layout2) {
        stop();
        return;
      }
      const selected = layout2.panelInfo.getSnapshot().activePanelId;
      if (selected === "cardbench") return;
      if (selected !== null) {
        stop();
        return;
      }
      if (archiveClearedPanel(layout2, workspaces, current)) {
        stop();
        layout2.selectPanel("cardbench");
      }
    }
    const inspect = () => queueMicrotask(check);
    disposers.push(layout2.panelInfo.subscribe(inspect), workspaces.subscribe(inspect));
    for (const input of inputs) host.addEventListener(input, stop, true);
    host.addEventListener("blur", stop);
    return (immediate = false) => {
      if (!watching) return;
      if (immediate) {
        stop();
        return;
      }
      const timer = setTimeout(stop, 2e3);
      disposers.push(() => clearTimeout(timer));
    };
  }

  // src/client/archive-request.js
  async function bounded(request, signal, timeout) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    let interrupt;
    const interrupted = new Promise((_, reject) => {
      interrupt = reject;
    });
    function stop(reason) {
      controller.abort(reason);
      interrupt(reason);
    }
    const cancel = () => stop(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stop(new DOMException("Timed out waiting for DSH", "TimeoutError")), timeout);
    try {
      const response = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return request(controller.signal);
      });
      return await Promise.race([interrupted, response]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }
  function sameBinding(target, row) {
    return row?.id === target.record.id && Number.isSafeInteger(row.rev) && (target.kind === "card" || row.cardId === target.record.cardId && row.sessionId === target.record.sessionId);
  }
  function stateOf(target, row) {
    if (target.kind === "card") return { status: row.status, pending: row.pendingAction };
    return { status: row.archivedAt ? "archived" : "active", pending: pendingThreadAction(row) };
  }
  function archiveOutcomeFor(target, row, snapshot) {
    const { kind, record, action } = target;
    const cardId = kind === "card" ? record.id : record.cardId;
    if (snapshot.archiveOperations?.some((op) => op.cardId === cardId)) return "running";
    if (!row) return "missing";
    if (!sameBinding(target, row)) return "changed";
    if (row.rev < record.rev) return "unknown";
    const { status, pending } = stateOf(target, row);
    if (pending) return pending === action ? "pending" : "changed";
    if (kind === "native") {
      const native = snapshot.nativeArchiveStatus;
      if (native?.nodeId !== record.id || native.sessionId !== record.sessionId || typeof native.archived !== "boolean") return "unknown";
      if (!native.archived) return "confirmed";
    } else if (status === (action === "archive" ? "archived" : "active")) return "confirmed";
    return row.rev === record.rev ? "unchanged" : "changed";
  }
  function createArchiveRequests({ api, readBoard, writeTimeout = 15e3, readTimeout = 6500 }) {
    async function check(target, { signal } = {}) {
      try {
        const nativeId = target.kind === "native" ? target.record.id : void 0;
        const { data: snapshot } = await bounded((s) => readBoard(void 0, s, nativeId), signal, readTimeout);
        if (signal?.aborted) return { outcome: "cancelled", verified: false };
        const rows = target.kind === "card" ? snapshot?.cards : snapshot?.threads;
        if (!Array.isArray(snapshot?.cards) || !Array.isArray(rows) || snapshot.archiveOperations !== void 0 && !Array.isArray(snapshot.archiveOperations)) {
          return { outcome: "unknown", verified: false };
        }
        const row = rows.find((candidate) => candidate.id === target.record.id);
        return { outcome: archiveOutcomeFor(target, row, snapshot), row, snapshot, verified: true };
      } catch (error) {
        return { outcome: signal?.aborted ? "cancelled" : "unknown", error, verified: false };
      }
    }
    async function run(target, { signal, onChecking, onWriteEnd } = {}) {
      const { kind, record, action } = target;
      const verb = kind === "native" ? "restoreNativeSession" : kind === "thread" ? action + "Thread" : action;
      let confirmed = false;
      try {
        const data = await bounded((s) => api(ROUTES.dispatch, {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: s,
          body: JSON.stringify({ verb, payload: { id: record.id }, ifRev: record.rev })
        }), signal, writeTimeout);
        if (signal?.aborted) return { outcome: "cancelled", verified: false };
        const row = kind === "card" ? data?.card : data?.thread;
        if (kind !== "native" && data?.ok && sameBinding(target, row) && row.rev >= record.rev) {
          const { status, pending } = stateOf(target, row);
          confirmed = !pending && status === (action === "archive" ? "archived" : "active");
        }
        if (confirmed) return { outcome: "confirmed", row, verified: false };
      } catch (error) {
        if (signal?.aborted) return { outcome: "cancelled", verified: false };
        if (error?.status === 401 || error?.status === 403 || error?.status >= 400 && error.status < 500 && error.data?.ok === false && error.code) throw error;
      } finally {
        onWriteEnd?.(confirmed);
      }
      if (signal?.aborted) return { outcome: "cancelled", verified: false };
      onChecking?.();
      return check(target, { signal });
    }
    return { run, check };
  }

  // src/client/operations.js
  function createOperations(publish) {
    let snapshot = Object.freeze({});
    const lifetime = new AbortController();
    function update(resources, record) {
      const next = { ...snapshot };
      for (const key of resources) {
        if (record) next[key] = record;
        else delete next[key];
      }
      snapshot = Object.freeze(next);
      publish(snapshot);
    }
    async function run(resources, details, task) {
      if (lifetime.signal.aborted || resources.some((key) => snapshot[key])) return;
      let record = Object.freeze({ ...details, phase: details.phase || "requesting" });
      update(resources, record);
      try {
        lifetime.signal.throwIfAborted();
        return await task({
          signal: lifetime.signal,
          setPhase(phase) {
            if (lifetime.signal.aborted || record.phase === phase) return;
            record = Object.freeze({ ...record, phase });
            update(resources, record);
          }
        });
      } finally {
        if (!lifetime.signal.aborted) update(resources);
      }
    }
    function dispose() {
      lifetime.abort();
      snapshot = Object.freeze({});
      publish(snapshot);
    }
    return { run, signal: lifetime.signal, dispose };
  }

  // src/shared/node-tree.js
  function cardRoot(card, thread = null) {
    return {
      id: card.id,
      cardId: card.id,
      kind: "root",
      title: card.title,
      card,
      thread,
      parent: null,
      children: [],
      depth: 0
    };
  }
  function buildNodeTree(card, threads) {
    const root = cardRoot(card);
    const nodes = /* @__PURE__ */ new Map([[root.id, root]]);
    const bySession = /* @__PURE__ */ new Map();
    for (const thread of threads) {
      if (thread.cardId !== card.id) continue;
      let node;
      if (thread.id === root.id) {
        node = root;
        root.thread = thread;
        if (thread.kind !== "root" || thread.parentThreadId !== void 0) root.parentIssue = "invalidRoot";
      } else {
        node = {
          id: thread.id,
          cardId: card.id,
          kind: thread.kind,
          title: thread.title,
          card: null,
          thread,
          parent: null,
          children: [],
          depth: 0
        };
        nodes.set(node.id, node);
      }
      if (thread.sessionId) {
        bySession.set(thread.sessionId, bySession.has(thread.sessionId) ? null : node);
      }
    }
    for (const node of nodes.values()) {
      if (node === root) continue;
      const { parentThreadId, parentSessionId } = node.thread;
      const explicit = nodes.get(parentThreadId);
      const legacy = bySession.get(parentSessionId);
      if (parentThreadId !== void 0 && !explicit) node.parentIssue = "missing";
      else if (!explicit && legacy === null) node.parentIssue = "ambiguousSession";
      node.parent = explicit || legacy || root;
    }
    const resolved = /* @__PURE__ */ new Set([root]);
    for (const node of nodes.values()) {
      if (resolved.has(node)) continue;
      const visiting = /* @__PURE__ */ new Set();
      let cursor = node;
      while (!resolved.has(cursor)) {
        if (visiting.has(cursor)) {
          let first = cursor;
          for (let member = cursor.parent; member !== cursor; member = member.parent) {
            if (member.id < first.id) first = member;
          }
          first.parent = root;
          first.parentIssue = "cycle";
          break;
        }
        visiting.add(cursor);
        cursor = cursor.parent;
      }
      for (const visited of visiting) resolved.add(visited);
    }
    for (const node of nodes.values()) node.parent?.children.push(node);
    for (const node of nodes.values()) {
      node.children.sort((a, b) => (a.thread.createdAt || "").localeCompare(b.thread.createdAt || "") || a.id.localeCompare(b.id));
    }
    for (const node of walkSubtree(root)) if (node.parent) node.depth = node.parent.depth + 1;
    return { root, nodes };
  }
  function nodePath(node) {
    const path = [];
    for (let ancestor = node; ancestor; ancestor = ancestor.parent) path.push(ancestor);
    return path.reverse();
  }
  function* walkSubtree(node, collapsed) {
    const stack = [node];
    while (stack.length) {
      const current = stack.pop();
      yield current;
      if (!collapsed?.has(current.id)) {
        for (let i = current.children.length - 1; i >= 0; i--) stack.push(current.children[i]);
      }
    }
  }

  // src/client/board-model.js
  var empty = Object.freeze([]);
  function createBoardModel(getSnapshot) {
    let cards;
    let cardsById;
    let threads;
    let nodesByCard = /* @__PURE__ */ new Map();
    const outlines = /* @__PURE__ */ new WeakMap();
    const discussions = /* @__PURE__ */ new WeakMap();
    function findCard(id) {
      const rows = getSnapshot().cards;
      if (cards !== rows) {
        cardsById = new Map(rows.map((card) => [card.id, card]));
        cards = rows;
      }
      return cardsById.get(id) ?? null;
    }
    function getNodesFor(cardId) {
      const rows = getSnapshot().threads;
      if (threads !== rows) {
        const next = /* @__PURE__ */ new Map();
        for (const row of rows) {
          if (!next.has(row.cardId)) next.set(row.cardId, []);
          next.get(row.cardId).push(row);
        }
        for (const [id, nodes] of next) {
          const previous = nodesByCard.get(id);
          if (previous?.length === nodes.length && nodes.every((node, i) => node === previous[i])) {
            next.set(id, previous);
          }
        }
        nodesByCard = next;
        threads = rows;
      }
      return nodesByCard.get(cardId) ?? empty;
    }
    function getThreadsFor(cardId) {
      const nodes = getNodesFor(cardId);
      if (!discussions.has(nodes)) discussions.set(nodes, nodes.filter((thread) => thread.sessionId));
      return discussions.get(nodes);
    }
    function getBoardTree(card, rows = getNodesFor(card.id)) {
      const cached = outlines.get(card);
      if (cached?.rows === rows) return cached.tree;
      const tree = buildNodeTree(card, rows);
      outlines.set(card, { rows, tree });
      return tree;
    }
    return { findCard, getNodesFor, getThreadsFor, getBoardTree };
  }

  // src/client/board-read.js
  function sameJson(a, b, depth = 0, limit = 32) {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || depth >= limit) return false;
    if (Array.isArray(a)) {
      return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJson(item, b[i], depth + 1, limit));
    }
    if (Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key], depth + 1, !depth && key === "blocks" ? 67 : limit));
  }
  var validId = (id) => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id);
  var validEdgeId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
  var endpoint = (value) => validId(value?.cardId) && validId(value.nodeId) && Object.keys(value).length === 2;
  var coordinate = (value) => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
  function validRow(table, row) {
    if (!Number.isSafeInteger(row?.rev) || row.rev < 1) return false;
    if (table === "positions") return Object.keys(row).length === 5 && validId(row.id) && coordinate(row.x) && coordinate(row.y) && Number.isSafeInteger(row.z) && row.z >= 0;
    return Object.keys(row).length === 6 && validEdgeId(row.id) && endpoint(row.a) && endpoint(row.b) && typeof row.deleted === "boolean" && typeof row.directed === "boolean" && (row.a.cardId !== row.b.cardId || row.a.nodeId !== row.b.nodeId);
  }
  function applyBoardOps(base, ops) {
    if (!Array.isArray(ops) || !ops.length) return null;
    const edits = /* @__PURE__ */ new Map();
    for (const op of ops) {
      if (!op || !["positions", "edges"].includes(op.table) || Object.keys(op).length !== 2) return null;
      const { table } = op;
      if (!edits.has(table)) edits.set(table, new Map(base[table].map((row) => [row.id, row])));
      const rows = edits.get(table);
      if (Object.hasOwn(op, "put") && validRow(table, op.put)) {
        const row = op.put, previous = rows.get(row.id);
        if (previous && row.rev <= previous.rev) {
          if (!sameJson(row, previous)) return null;
        } else rows.set(row.id, row);
      } else if (table === "edges" && validEdgeId(op.remove)) rows.delete(op.remove);
      else return null;
    }
    const next = { ...base };
    for (const [table, rows] of edits) next[table] = [...rows.values()];
    return next;
  }
  function reconcileRead(records, initial, current) {
    const existing = new Map(current.map((record) => [record.id, record]));
    const original = initial === current ? existing : new Map(initial.map((record) => [record.id, record]));
    const result = /* @__PURE__ */ new Map();
    for (const record of records) {
      const prior = existing.get(record.id);
      if (!prior && original.has(record.id)) continue;
      const unchanged = prior && prior.rev === record.rev && sameJson(prior, record);
      result.set(record.id, unchanged ? prior : record);
    }
    if (initial !== current) {
      for (const record of current) {
        const fromRead = result.get(record.id);
        if (record !== original.get(record.id) && (!fromRead || record.rev > fromRead.rev)) result.set(record.id, record);
      }
    }
    const rows = [...result.values()];
    return rows.length === current.length && rows.every((row, i) => row === current[i]) ? current : rows;
  }

  // src/client/board-replica.js
  function createBoardReplica({ readBoard, state, snapshot, publish, errorMessage }) {
    let serial = 0, accepted = 0, lastFull = 0, generation = 0;
    let cursor, etag, confirmed, active, foreground;
    let disposed = false;
    const pending = /* @__PURE__ */ new Map();
    const lifetime = new AbortController();
    const localWrite = /* @__PURE__ */ Symbol("board write");
    function ticket() {
      return { order: ++serial, initial: state() };
    }
    function current(read) {
      return !disposed && read.order >= accepted;
    }
    function invalidate() {
      cursor = etag = confirmed = void 0;
      pending.clear();
      active?.abort(localWrite);
    }
    function acceptFull(data, read, result = {}, started = read.order) {
      if (!current(read)) return;
      const clean = snapshot(data, read.initial, started);
      accepted = read.order;
      lastFull = read.order;
      generation++;
      pending.clear();
      if (!clean) {
        invalidate();
        return;
      }
      cursor = result.cursor;
      etag = result.etag;
      confirmed = cursor ? { positions: state().positions, edges: state().edges } : void 0;
      if (active?.order < read.order) active.abort();
    }
    function acceptArchive(data, read) {
      if (disposed || read.order < lastFull) return false;
      if (current(read)) acceptFull(data, read);
      else {
        const { positions, edges } = state();
        acceptFull({ ...data, positions, edges }, { order: ++serial, initial: { ...read.initial, positions, edges } }, {}, read.order);
      }
      return true;
    }
    function beginWrite() {
      return { generation, confirmed };
    }
    function acceptRow(table, row, write) {
      if (!row || disposed) return false;
      const rows = state()[table], shown = rows.find((item) => item.id === row.id);
      if (sameJson(shown, row)) return true;
      const before = write.confirmed?.[table].find((item) => item.id === row.id);
      const now = confirmed?.[table].find((item) => item.id === row.id);
      if (write.generation !== generation || before !== now) return false;
      if (shown && shown.rev >= row.rev) return shown.rev > row.rev;
      if (confirmed) {
        pending.set(table + ":" + row.id, { table, row });
        active?.abort(localWrite);
      } else invalidate();
      const next = shown ? rows.map((item) => item === shown ? row : item) : [...rows, row];
      publish({ [table]: next });
      return true;
    }
    function acceptDelta(result) {
      const next = applyBoardOps(confirmed, result.data?.ops);
      if (!next) return false;
      for (const { table, row } of pending.values()) {
        const actual = next[table].find((item) => item.id === row.id);
        if (!actual || actual.rev <= row.rev && !sameJson(actual, row)) return false;
      }
      const patch = {};
      for (const table of ["positions", "edges"]) {
        if (next[table] === confirmed[table]) continue;
        const shown = state()[table];
        next[table] = reconcileRead(next[table], shown, shown);
        if (next[table] !== shown) patch[table] = next[table];
      }
      confirmed = next;
      cursor = result.cursor;
      if (result.data.ops.some((op) => Object.hasOwn(op, "remove"))) generation++;
      pending.clear();
      if (Object.keys(patch).length) publish(patch);
      return true;
    }
    async function perform({ background, signal, watch, force }) {
      if (!background) publish({ phase: "loading", error: null });
      const wantsSnapshot = !!force || !background;
      while (!disposed && !signal?.aborted) {
        const read = ticket(), request = new AbortController();
        request.order = read.order;
        active?.abort();
        active = request;
        const cancellation = AbortSignal.any([request.signal, lifetime.signal, ...signal ? [signal] : []]);
        let strong = wantsSnapshot;
        try {
          for (let attempt = 0; attempt < 2; attempt++) {
            const since = strong ? void 0 : cursor;
            const result = await readBoard(strong ? void 0 : etag, cancellation, void 0, !!watch, { since });
            cancellation.throwIfAborted();
            if (!current(read)) return true;
            if (result.mode === "snapshot" || !result.mode && !result.invalid && !result.unchanged) {
              acceptFull(result.data, read, result);
              return result.live;
            }
            if (result.mode === "delta" && confirmed && since === cursor && result.from === cursor && acceptDelta(result)) {
              accepted = read.order;
              return result.live;
            }
            if (result.mode === "idle" && since && since === cursor && !pending.size || result.unchanged && !strong && !since && etag) {
              accepted = read.order;
              if (state().phase !== "ready") publish({ phase: "ready", error: null });
              return result.live;
            }
            cursor = etag = confirmed = void 0;
            pending.clear();
            strong = true;
          }
          throw new Error(errorMessage());
        } catch (error) {
          if (wantsSnapshot && active === request && request.signal.reason === localWrite) continue;
          if (cancellation.aborted || !current(read)) return true;
          cursor = etag = confirmed = void 0;
          if (!background || !state().cards.length) publish({ phase: "error", error: errorMessage(error) });
          return false;
        } finally {
          if (active === request) active = void 0;
        }
      }
      return false;
    }
    async function load(options = {}) {
      if (disposed) return false;
      while (foreground) {
        await foreground;
        if (disposed || options.signal?.aborted) return false;
        if (options.background && !options.force) return true;
      }
      const reading = perform(options);
      if (options.background && !options.force) return reading;
      foreground = reading;
      try {
        return await reading;
      } finally {
        if (foreground === reading) foreground = void 0;
      }
    }
    return {
      ticket,
      acceptArchive,
      beginWrite,
      acceptRow,
      invalidate,
      load,
      sameGeneration(write) {
        return write.generation === generation;
      },
      supersede() {
        lastFull = accepted = ++serial;
        generation++;
        invalidate();
      },
      dispose() {
        disposed = true;
        invalidate();
        lifetime.abort();
      }
    };
  }

  // src/client/controller.js
  var boardTables = ["cards", "threads", "groups", "positions", "edges", "deletions"];
  var closedDetail = { openCardId: null, detailTab: "overview", outlineTarget: null, canvasReturn: null, drawerEdit: null, drawerError: null };
  function createBoardController(React, tr, clientServices) {
    const { api, messageOf, readBoard, readLatestTurn } = createTransport(tr);
    const archiveRequests = createArchiveRequests({ api, readBoard });
    const viewKey = "dsh-cardbench.view.v1";
    function readView() {
      try {
        const view = window.localStorage.getItem(viewKey);
        if (view === "network") return "canvas";
        return view === "split" || view === "canvas" ? view : "grid";
      } catch {
        return "grid";
      }
    }
    function changeView(view) {
      if (view === state.view) return;
      if (!["grid", "split", "canvas"].includes(view)) return;
      navigate({ view, canvasTarget: null, ...view !== "split" ? closedDetail : { canvasReturn: null } });
      try {
        window.localStorage.setItem(viewKey, view);
      } catch {
      }
    }
    const listeners = /* @__PURE__ */ new Set();
    const pendingPlacements = /* @__PURE__ */ new Map();
    const navigationKey = "dsh-cardbench.navigation.v1";
    let navigation;
    try {
      navigation = JSON.parse(window.sessionStorage.getItem(navigationKey));
    } catch {
    }
    const wasNetwork = navigation?.view === "network" || navigation?.section === "tree";
    const savedView = ["grid", "split", "canvas"].includes(navigation?.view) ? navigation.view : readView();
    let state = {
      phase: "idle",
      cards: [],
      threads: [],
      positions: [],
      edges: [],
      supportsEdgeTypes: false,
      deletions: [],
      deleteTarget: null,
      archivedSessionIds: /* @__PURE__ */ new Set(),
      kinds: KINDS.slice(),
      groups: DEFAULT_GROUPS,
      groupFilter: ALL_GROUPS,
      boardStatus: !wasNetwork && navigation?.boardStatus === "archived" ? "archived" : "active",
      canvasTarget: null,
      revealedCardId: null,
      outlineVisit: 0,
      view: wasNetwork ? "canvas" : savedView,
      noteErrors: {},
      query: "",
      composer: "",
      composerKind: "idea",
      ...closedDetail,
      discussDraft: "",
      operations: Object.freeze({}),
      archiveOperations: [],
      archiveChecks: /* @__PURE__ */ Object.create(null),
      discussMode: "new",
      forkThreadId: null,
      renamingThread: null,
      renameDraft: "",
      showArchivedThreads: false,
      error: null,
      toast: null
    };
    function getSnapshot() {
      return state;
    }
    const replica = createBoardReplica({
      readBoard,
      state: getSnapshot,
      snapshot: acceptBoard,
      publish: (patch) => set(patch, true),
      errorMessage: (error) => error ? messageOf(error) : tr("errBoardFormat")
    });
    const { load } = replica;
    const { findCard, getNodesFor, getThreadsFor, getBoardTree } = createBoardModel(getSnapshot);
    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
    let composerAttempt, disposed = false;
    function set(patch, fromReplica = false) {
      if (disposed) return;
      if (patch.composer === "" && state.composer !== "") composerAttempt = void 0;
      if (!fromReplica && boardTables.some((key) => Object.hasOwn(patch, key) && patch[key] !== state[key])) replica.invalidate();
      const scopeChanged = state.revealedCardId && ["query", "groupFilter", "view", "boardStatus"].some((key) => Object.hasOwn(patch, key) && patch[key] !== state[key]);
      state = { ...state, ...scopeChanged ? { revealedCardId: null, canvasTarget: null } : {}, ...patch };
      for (const listener of [...listeners]) listener();
    }
    function useStore(select = getSnapshot) {
      const read = () => select(state);
      return React.useSyncExternalStore(subscribe, read, read);
    }
    const operations = createOperations((snapshot) => set({ operations: snapshot }));
    const cardKey = (id) => "card:" + id;
    const remoteOperation = (id) => state.archiveOperations.find((operation) => operation.cardId === id);
    const cardOperation = (id) => state.operations[cardKey(id)] ?? remoteOperation(id) ?? (Object.hasOwn(state.archiveChecks, id) ? state.archiveChecks[id] : void 0);
    const isCardBusy = (id) => Boolean(state.operations[cardKey(id)] || remoteOperation(id));
    const isComposerBusy = () => Boolean(state.operations.composer);
    const isGroupBusy = () => Boolean(state.operations.groups);
    function mayWriteCard(id, verb, token, nodeId, retryingArchive = false) {
      if (isCardBusy(id)) return false;
      const checkpoint = state.archiveChecks[id];
      if (!retryingArchive && checkpoint && !["changed", "missing"].includes(checkpoint.outcome) && ["archive", "restore", "archiveThread", "restoreThread", "restoreNativeSession"].includes(verb)) {
        const target = archiveTargets.get(id);
        const row = target && archiveRow(target);
        if (checkpoint.outcome !== "pending" || target?.kind !== "thread" || !nodeId || nodeId !== row?.id || target.record.sessionId !== row.sessionId || pendingThreadAction(row) !== target.action) return false;
      }
      const deletion = state.deletions.find((plan) => plan.cardId === id);
      if (deletion) return verb === "deleteNode" && deletion.token === token;
      const card = findCard(id);
      if (!card) return verb === "deleteNode" && Boolean(token);
      if (card.pendingAction && card.pendingAction !== verb) return false;
      if (card.status === "archived" && verb !== "restore" && verb !== "deleteNode") return false;
      return !card.pendingDiscussion || !["archive", "restore", "deleteNode", "discuss"].includes(verb);
    }
    async function cardWrite(ids, verb, task, { required = false, nodeId, token } = {}) {
      if (ids.some((id) => !mayWriteCard(id, verb, token))) {
        if (required) throw new Error(tr("operationUnavailable"));
        return;
      }
      return operations.run(ids.map(cardKey), { verb, ...nodeId ? { nodeId } : {} }, task);
    }
    function activeNode(cardId, nodeId) {
      const row = getNodesFor(cardId).find((node) => node.id === nodeId);
      return row ? !row.archivedAt && !pendingThreadAction(row) : nodeId === cardId;
    }
    function followSessionArchives(list) {
      let active = true;
      let previousIds;
      function refreshArchives() {
        if (!active) return;
        const snapshot = list?.getSnapshot?.();
        const ids = snapshot?.archivedSessionIds;
        if (!ids || snapshot.phase === "pending" || ids === previousIds) return;
        previousIds = ids;
        const current = state.archivedSessionIds;
        if (ids.length === current.size && ids.every((id) => current.has(id))) return;
        set({ archivedSessionIds: new Set(ids) });
      }
      const unsubscribe = list?.subscribe?.(refreshArchives);
      refreshArchives();
      return () => {
        active = false;
        unsubscribe?.();
      };
    }
    function isSessionArchived(sessionId) {
      const snapshot = clientServices.workspaces?.list?.getSnapshot?.();
      if (snapshot?.phase !== "pending" && snapshot?.archivedSessionIds) {
        const archived = snapshot.archivedSessionIds.includes(sessionId);
        if (archived !== state.archivedSessionIds.has(sessionId)) {
          set({ archivedSessionIds: new Set(snapshot.archivedSessionIds) });
        }
        return archived;
      }
      return state.archivedSessionIds.has(sessionId);
    }
    let navigationVersion = 0;
    let detailTabVersion = 0;
    function leavePage() {
      navigationVersion++;
      stopArchiveNavigation(clientServices);
      if (state.deleteTarget) set({ deleteTarget: null });
    }
    function isCurrentDetail(version, cardId) {
      return version === navigationVersion && state.openCardId === cardId;
    }
    function navigate(patch) {
      navigationVersion++;
      set({ drawerError: null, ...patch });
      const { view, boardStatus } = state;
      try {
        window.sessionStorage.setItem(navigationKey, JSON.stringify({ view, boardStatus }));
      } catch {
      }
    }
    function openCanvas(cardId = null, nodeId = cardId) {
      const previous = state.canvasReturn;
      let target = cardId ? { cardId, nodeId } : null;
      if (previous && previous.cardId === cardId && previous.nodeId === nodeId) {
        target = previous.canvasView ? previous : null;
      }
      navigate({
        ...closedDetail,
        view: "canvas",
        boardStatus: "active",
        revealedCardId: cardId,
        canvasTarget: target
      });
    }
    function changeBoardStatus(boardStatus) {
      navigate({ boardStatus, query: "", canvasTarget: null, ...closedDetail });
    }
    let toastTimer = null;
    function showToast(message, actionLabel, action, cardId) {
      if (disposed) return;
      if (toastTimer !== null) clearTimeout(toastTimer);
      set({ toast: { message, actionLabel, action, ...cardId ? { cardId } : {} } });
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
    function canInsertAfter(write) {
      if (!write || replica.sameGeneration(write)) return true;
      void load({ background: true, force: true });
      return false;
    }
    function upsert(card, allowInsert = false) {
      const existing = findCard(card.id);
      if (!existing && !allowInsert || existing?.rev > card.rev) return;
      set({ cards: sortCards([card, ...state.cards.filter((item) => item.id !== card.id)]) });
    }
    function groupState(groups) {
      const active = (id) => groups.some((group) => group.id === id && !group.deleted);
      return {
        groups,
        groupFilter: state.groupFilter === null || active(state.groupFilter) ? state.groupFilter : ALL_GROUPS,
        composerKind: active(state.composerKind) ? state.composerKind : null
      };
    }
    function groupFilterState(id) {
      const composerKind = id === ALL_GROUPS ? cardGroupId({ kind: "idea" }, state.groups) : id;
      return { groupFilter: id, ...state.composer.trim() ? {} : { composerKind } };
    }
    function filterGroup(id) {
      set(groupFilterState(id));
    }
    async function writeGroup(verb, payload, ifRev) {
      function accept(group) {
        if (!group || state.groups.some((row) => row.id === group.id && row.rev >= group.rev)) return;
        const groups = state.groups.some((row) => row.id === group.id) ? state.groups.map((row) => row.id === group.id ? group : row) : [...state.groups, group];
        set(groupState(groups));
      }
      try {
        const data = await send(verb, payload, ifRev);
        if (!data?.group) throw new Error(tr("errIncompleteResponse"));
        accept(data.group);
        return data.group;
      } catch (error) {
        accept(error.data?.group);
        throw error;
      }
    }
    async function moveToGroup(card, groupId) {
      try {
        const data = await send("update", { id: card.id, groupId }, card.rev);
        upsert(data.card);
      } catch (error) {
        if (error.data?.card) upsert(error.data.card);
        throw error;
      }
    }
    function hostArchives(data) {
      const next = (data.archiveOperations ?? []).map((row) => {
        const previous = state.archiveOperations.find((op) => op.cardId === row.cardId && op.nodeId === row.nodeId && op.verb === row.verb);
        return previous ?? Object.freeze({ ...row, phase: "requesting" });
      });
      return next.length === state.archiveOperations.length && next.every((row, i) => row === state.archiveOperations[i]) ? state.archiveOperations : next;
    }
    let archiveFacts = {};
    function acceptBoard(data, initial, readOrder) {
      if (!Array.isArray(data?.cards) || ["threads", "groups", "positions", "edges", "deletions", "archiveOperations"].some(
        (field) => data[field] !== void 0 && !Array.isArray(data[field])
      )) {
        throw new Error(tr("errBoardFormat"));
      }
      archiveFacts = { archiveOperations: data.archiveOperations, nativeArchiveStatus: data.nativeArchiveStatus };
      const mergedCards = reconcileRead(data.cards, initial.cards, state.cards);
      const sorted = mergedCards === state.cards ? mergedCards : sortCards(mergedCards);
      const cards = sorted === state.cards || sorted.length === state.cards.length && sorted.every((card, i) => card === state.cards[i]) ? state.cards : sorted;
      const canCacheSnapshot = boardTables.every((key) => initial[key] === state[key]);
      const lostOpenCard = state.openCardId && !cards.some((card) => card.id === state.openCardId);
      if (lostOpenCard) navigationVersion++;
      set({
        phase: "ready",
        ...state.phase === "error" ? { error: null } : {},
        ...lostOpenCard ? closedDetail : {},
        cards,
        threads: reconcileRead(data.threads ?? [], initial.threads, state.threads),
        positions: reconcileRead(data.positions ?? [], initial.positions, state.positions),
        edges: reconcileRead(data.edges ?? [], initial.edges, state.edges),
        supportsEdgeTypes: Array.isArray(data.edgeTypes) && data.edgeTypes.includes("undirected"),
        deletions: data.deletions ?? [],
        archiveOperations: hostArchives(data),
        kinds: Array.isArray(data?.kinds) && data.kinds.length > 0 ? data.kinds : KINDS.slice(),
        ...groupState(reconcileRead(data.groups ?? DEFAULT_GROUPS, initial.groups, state.groups))
      }, true);
      for (const [id, target] of archiveTargets) {
        const outcome = archiveOutcomeFor(target, archiveRow(target), data);
        if (outcome === "confirmed" || outcome === "missing") rememberArchive(id, target);
        else if (outcome !== "unknown" && outcome !== state.archiveChecks[id]?.outcome) rememberArchive(id, target, outcome);
      }
      for (const [id, intent] of pendingPlacements) {
        if (readOrder <= intent.after) continue;
        pendingPlacements.delete(id);
        queueMicrotask(() => placeCreatedCard(id, intent.placement));
      }
      return canCacheSnapshot;
    }
    function send(verb, payload, ifRev) {
      const body = { verb, payload, ifRev };
      return post(ROUTES.dispatch, body);
    }
    async function post(path, body) {
      const signal = operations.signal;
      const result = await api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
      signal.throwIfAborted();
      return result;
    }
    function rememberDeletion(plan) {
      set({ deletions: [...state.deletions.filter((row) => row.cardId !== plan.cardId), plan] });
    }
    async function planNodeDeletion({ cardId, nodeId }, mode, signal) {
      const data = await api(ROUTES.dispatch, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal,
        body: JSON.stringify({ verb: "planNodeDeletion", payload: { cardId, nodeId, mode } })
      });
      if (!data?.ok || data.plan?.cardId !== cardId || data.plan.nodeId !== nodeId || data.plan.mode !== mode || typeof data.plan.title !== "string" || typeof data.plan.token !== "string" || !data.plan.token || !["directChildren", "nodeCount", "sessionCount", "sharedSessionCount", "edgeCount"].every(
        (field) => Number.isSafeInteger(data.plan[field]) && data.plan[field] >= 0
      )) throw new Error(tr("errIncompleteResponse"));
      if (data.plan.pending && !signal?.aborted) rememberDeletion(data.plan);
      return data.plan;
    }
    async function deleteNode(plan) {
      const { cardId, nodeId, mode, token } = plan;
      let data;
      try {
        data = await send("deleteNode", { cardId, nodeId, mode, token });
        if (!data?.ok || data.cardId !== cardId || data.nodeId !== nodeId || !Array.isArray(data.deletedNodeIds)) {
          throw new Error(tr("errIncompleteResponse"));
        }
      } catch (error) {
        if (error.code === "stale_revision") {
          set({ deletions: state.deletions.filter((row) => row.token !== token) });
        } else if (error.data?.plan?.pending) rememberDeletion(error.data.plan);
        void load({ background: true });
        throw error;
      }
      const ids = new Set(data.deletedNodeIds);
      const removed = (end) => end.cardId === cardId && (data.deletedCard || ids.has(end.nodeId));
      replica.supersede();
      set({
        cards: data.deletedCard ? state.cards.filter((card) => card.id !== cardId) : state.cards,
        threads: state.threads.filter((row) => row.cardId !== cardId || !data.deletedCard && !ids.has(row.id)),
        positions: data.deletedCard ? state.positions.filter((row) => row.id !== cardId) : state.positions,
        edges: state.edges.filter((row) => !removed(row.a) && !removed(row.b)),
        deletions: state.deletions.filter((row) => row.token !== token)
      });
      if (data.deletedCard && state.openCardId === cardId) closeDrawer();
      showToast(tr("nodeDeleted").replace("{title}", () => plan.title), null, null);
      await load({ background: true });
      return data;
    }
    function moveCard(id, x, y, ifRev) {
      return cardWrite([id], "moveCard", () => placeCard(id, x, y, ifRev));
    }
    function placeCreatedCard(id, placement) {
      const card = findCard(id);
      if (!disposed && card?.status === "active" && !card.pendingAction && !state.positions.some((row) => row.id === id)) {
        void moveCard(id, placement.x, placement.y, 0);
      }
    }
    async function placeCard(id, x, y, ifRev) {
      const write = replica.beginWrite();
      try {
        const result = await send("moveCard", { id, x, y }, ifRev);
        if (result?.position?.id !== id || !Number.isInteger(result.position.rev)) throw new Error(tr("errIncompleteResponse"));
        if (!replica.acceptRow("positions", result.position, write)) await load({ background: true, force: true });
      } catch (error) {
        if (error.data?.position?.id === id) replica.acceptRow("positions", error.data.position, write);
        await load({ background: true, force: true });
        showToast(error.code === "stale_revision" ? tr("canvasConflict") : messageOf(error), null, null);
      }
    }
    async function changeEdge(verb, a, b, expectedRev, directed) {
      const write = replica.beginWrite();
      const same2 = (p, q) => p.cardId === q.cardId && p.nodeId === q.nodeId;
      const prior = state.edges.find((edge) => edge.directed === directed && (same2(edge.a, a) && same2(edge.b, b) || !directed && same2(edge.a, b) && same2(edge.b, a)));
      try {
        const result = await send(verb, { a, b, directed }, expectedRev ?? prior?.rev ?? 0);
        if (!result?.ok || typeof result.changed !== "boolean" || !Object.hasOwn(result, "edge") || result.changed && !Number.isSafeInteger(result.edge?.rev)) throw new Error(tr("errIncompleteResponse"));
        if (result.edge && result.edge.directed !== directed) {
          await load({ background: true, force: true });
          throw new Error(tr("netUpdateHost"));
        }
        if (result.edge && !replica.acceptRow("edges", result.edge, write)) {
          await load({ background: true, force: true });
          return null;
        }
        return result;
      } catch (error) {
        if (error.data?.edge) replica.acceptRow("edges", error.data.edge, write);
        if (error.code === "edge_type_conflict") {
          for (const conflict of error.data.conflicts ?? []) replica.acceptRow("edges", conflict, write);
          await load({ background: true, force: true });
          showToast(tr(directed ? "netTypeConflictDirected" : "netTypeConflictUndirected"));
        } else if (error.code === "stale_revision") {
          await load({ background: true, force: true });
          showToast(tr("netChangedElsewhere"));
        } else {
          showToast(messageOf(error));
        }
        return null;
      }
    }
    function splitNote(text) {
      const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
      const title = (lines.shift() ?? "").trim();
      const body = lines.join("\n").replace(/^\n+/, "");
      let sizeError = "";
      if (title.length > MAX_TITLE) sizeError = tr("composerTitleLimit").replace("{n}", MAX_TITLE);
      else if (body.length > MAX_BODY) sizeError = tr("composerBodyLimit").replace("{n}", MAX_BODY);
      return { title, body, sizeError };
    }
    const elements = { composer: null, board: null };
    function focusComposer() {
      try {
        elements.composer?.focus();
      } catch {
      }
    }
    async function createNote() {
      const write = replica.beginWrite();
      const draft = state.composer;
      const kind = state.composerKind;
      const version = navigationVersion;
      const focus = globalThis.document?.activeElement;
      const { title, body, sizeError } = splitNote(draft);
      if (!title || sizeError) return;
      const placement = state.view === "canvas" && elements.canvasPlacement?.();
      const resetGroup = (id) => id != null && state.composerKind === null && state.groups.some((group) => group.id === id && group.deleted);
      if (!composerAttempt || composerAttempt.title !== title || composerAttempt.body !== body || composerAttempt.groupId !== kind && !resetGroup(composerAttempt.groupId)) {
        composerAttempt = { title, body, groupId: kind, kind: KINDS.includes(kind) ? kind : "idea", requestId: newRequestId() };
      }
      const attempt = composerAttempt;
      try {
        const data = await send("create", attempt);
        if (!data?.ok || !data.card?.id) throw new Error(tr("errIncompleteResponse"));
        const sameAttempt = composerAttempt === attempt;
        if (sameAttempt) composerAttempt = void 0;
        if (replica.sameGeneration(write)) upsert(data.card, true);
        if (findCard(data.card.id)) {
          if (placement) placeCreatedCard(data.card.id, placement);
        } else {
          if (placement) pendingPlacements.set(data.card.id, { after: replica.ticket().order, placement });
          void load({ background: true, force: true });
        }
        if (!sameAttempt || state.composer !== draft || state.composerKind !== kind && !resetGroup(kind)) return;
        set({ composer: "", error: null });
        if (state.groupFilter !== ALL_GROUPS && state.groupFilter !== kind) {
          showToast(tr("postedOtherGroup"), tr("showGroup"), () => filterGroup(cardGroupId(data.card, state.groups)));
        }
        if (version !== navigationVersion || focus !== globalThis.document?.activeElement) return;
        try {
          if (elements.board) elements.board.scrollTop = 0;
        } catch {
        }
        focusComposer();
      } catch (error) {
        if (composerAttempt !== attempt) return;
        if (error.code === "group_unavailable") composerAttempt = void 0;
        set({ error: error.code === "card_create_retired" ? tr("composerAlreadyDeleted") : messageOf(error) });
      }
    }
    function openCard(cardId, outlineTarget = null, canvasView = null) {
      const card = findCard(cardId);
      if (!card) return;
      navigate({
        boardStatus: card.status,
        canvasTarget: null,
        canvasReturn: state.view === "canvas" ? { cardId, nodeId: outlineTarget?.nodeId ?? cardId, canvasView } : null,
        ...outlineTarget && state.view !== "canvas" && state.groupFilter !== ALL_GROUPS && state.groupFilter !== cardGroupId(card, state.groups) ? groupFilterState(ALL_GROUPS) : {},
        openCardId: cardId,
        outlineTarget,
        outlineVisit: outlineTarget ? state.outlineVisit + 1 : state.outlineVisit,
        detailTab: outlineTarget || state.view === "split" && state.detailTab === "outline" ? "outline" : "overview",
        drawerEdit: null,
        discussDraft: "",
        discussMode: "new",
        forkThreadId: null,
        renamingThread: null,
        renameDraft: "",
        showArchivedThreads: false
      });
    }
    function closeDrawer() {
      navigationVersion++;
      set(closedDetail);
    }
    function changeDetailTab(tab) {
      if (tab === state.detailTab || tab !== "overview" && tab !== "outline") return;
      detailTabVersion++;
      set({ detailTab: tab });
    }
    function beginDrawerEdit(card, field) {
      const kind = cardGroupId(card, state.groups);
      set({ drawerEdit: { card, field, rev: card.rev, value: card[field] ?? "", kind, initialGroup: kind }, drawerError: null });
    }
    function changeDrawerEdit(patch) {
      set({ drawerEdit: { ...state.drawerEdit, ...patch } });
    }
    function cancelDrawerEdit() {
      set({ drawerEdit: null, drawerError: null });
    }
    async function saveDrawerEdit() {
      const edit = state.drawerEdit;
      if (!edit) return;
      const { card, field, value, kind } = edit;
      const changes = {};
      if (field === "title") {
        const title = value.trim();
        if (!title) return;
        if (title !== card.title) changes.title = title;
      } else {
        if (value !== (card.body ?? "")) changes.body = value;
        if (kind !== edit.initialGroup) {
          changes.groupId = kind;
          if (KINDS.includes(kind)) changes.kind = kind;
        }
      }
      if (!Object.keys(changes).length) return cancelDrawerEdit();
      const version = navigationVersion;
      const sameEditor = () => isCurrentDetail(version, card.id) && state.drawerEdit?.card === card && state.drawerEdit.field === field;
      try {
        const data = await send("update", { id: card.id, ...changes }, edit.rev);
        upsert(data.card);
        if (!sameEditor()) return;
        if (state.drawerEdit === edit) cancelDrawerEdit();
        else changeDrawerEdit({ card: data.card, rev: data.card.rev });
      } catch (error) {
        const latest = error?.code === "stale_revision" && error.data?.card;
        if (latest) upsert(latest);
        if (!sameEditor()) return;
        if (latest) changeDrawerEdit({ rev: latest.rev });
        set({ drawerError: messageOf(error) });
      }
    }
    function setThread(thread, allowInsert = false, write) {
      const existing = state.threads.find((item) => item.id === thread.id);
      if (!findCard(thread.cardId) || !existing && (!allowInsert || !canInsertAfter(write)) || existing?.rev > thread.rev) return;
      set({ threads: [thread, ...state.threads.filter((item) => item.id !== thread.id)] });
    }
    async function createIdeaNode(cardId, parentThreadId, title, nodeId) {
      const write = replica.beginWrite();
      const data = await send("createNode", { id: cardId, parentThreadId: parentThreadId ?? cardId, title, nodeId });
      setThread(data.thread, true, write);
      return data.thread;
    }
    function applyBinding(data, write) {
      if (data?.card) upsert(data.card);
      if (data?.thread) setThread(data.thread, true, write);
    }
    async function chatWithNode(cardId, nodeId, message, isCurrent = () => true) {
      const write = replica.beginWrite();
      const version = navigationVersion;
      const tabVersion = detailTabVersion;
      let data;
      try {
        data = await post(ROUTES.discuss, { cardId, nodeId, message });
      } catch (error) {
        applyBinding(error.data, write);
        throw error;
      }
      applyBinding(data, write);
      if (isCurrentDetail(version, cardId) && tabVersion === detailTabVersion && isCurrent()) {
        if (!openSession(data.sessionId)) throw new Error(state.drawerError);
      } else {
        showToast(tr("discussionStarted"), tr("openDiscussion"), () => openSession(data.sessionId));
      }
      return data;
    }
    function reportThreadError(error, thread, version) {
      if (error?.data?.card?.id === thread.cardId) upsert(error.data.card);
      if (error?.data?.thread?.id === thread.id) setThread(error.data.thread);
      const reason = error?.data?.failedThreads?.find((failed) => failed.id === thread.id);
      const message = reason?.code === "workspace/session-active" ? tr("sessionRunning") : error?.code === "stale_revision" ? tr("nodeChanged") : messageOf(error);
      if (isCurrentDetail(version, thread.cardId)) set({ drawerError: message });
      else showToast(message, null, null);
    }
    const archiveTargets = /* @__PURE__ */ new Map();
    function rememberArchive(id, target, outcome) {
      const archiveChecks = Object.assign(/* @__PURE__ */ Object.create(null), state.archiveChecks);
      if (outcome) {
        archiveTargets.set(id, target);
        archiveChecks[id] = Object.freeze({ ...archiveDetails(target), cardId: id, phase: "unknown", outcome });
      } else {
        archiveTargets.delete(id);
        delete archiveChecks[id];
      }
      set({ archiveChecks });
    }
    function archiveDetails({ kind, record, action }) {
      if (kind === "card") return { verb: action };
      return { verb: kind === "native" ? "restoreNativeSession" : action + "Thread", nodeId: record.id };
    }
    function archiveRow(target) {
      return target.kind === "card" ? findCard(target.record.id) : getNodesFor(target.record.cardId).find((thread) => thread.id === target.record.id);
    }
    function reportArchiveError(error, target, version) {
      const { kind, record } = target;
      if (kind === "thread") {
        if (version === navigationVersion && archiveRow(target)) return reportThreadError(error, record, version);
        if (error.data?.thread?.id === record.id) setThread(error.data.thread);
        if (error.data?.card?.id === record.cardId) upsert(error.data.card);
        return;
      }
      if (kind === "native") {
        if (error.data?.thread?.id === record.id) setThread(error.data.thread);
        if (error.code === "session_missing") throw new Error(tr("turnSessionMissing"));
        if (error.code === "session_sync_failed") throw new Error(tr("nativeRestoreFailed"));
        if (error.code === "stale_revision") throw new Error(tr("nodeChanged"));
        throw error;
      }
      if (error.data?.card) upsert(error.data.card);
      if (!findCard(record.id)) return;
      const failures = error.data?.failedThreads || [];
      const detail = failures.map((row) => row.title + " — " + (row.code === "workspace/session-active" ? tr("sessionRunning") : row.message || tr("errGeneric"))).join("\n");
      const message = error.code === "session_sync_failed" ? [tr("syncFailed"), detail || messageOf(error)].join("\n") : messageOf(error);
      set({ noteErrors: { ...state.noteErrors, [record.id]: message } });
    }
    async function observeArchive(target, handle, checking) {
      const { kind, record, action } = target;
      const cardId = kind === "card" ? record.id : record.cardId;
      const version = navigationVersion;
      let read = checking ? replica.ticket() : void 0;
      function beginCheck() {
        read = replica.ticket();
        handle.setPhase("confirming");
      }
      const ids = kind === "card" ? getThreadsFor(cardId).map((row) => row.sessionId) : [record.sessionId].filter(Boolean);
      const stopNavigation = !checking && action === "archive" ? keepBoardOnArchive(clientServices, ids) : void 0;
      try {
        const result = checking ? await archiveRequests.check(target, handle) : await archiveRequests.run(target, {
          ...handle,
          onChecking: beginCheck,
          onWriteEnd: (confirmed) => stopNavigation?.(!confirmed)
        });
        if (handle.signal.aborted || result.outcome === "cancelled") return;
        const superseded = result.snapshot && !replica.acceptArchive(result.snapshot, read);
        const current = archiveRow(target);
        if (!current || current.cardId !== record.cardId || kind !== "card" && current.sessionId !== record.sessionId) {
          rememberArchive(cardId, target);
          return;
        }
        if (superseded || result.row && current.rev > result.row.rev) {
          const observed = archiveOutcomeFor(target, current, archiveFacts);
          rememberArchive(cardId, target, observed === "confirmed" ? void 0 : observed);
          return;
        }
        if (result.row && !result.snapshot) {
          if (kind === "card") upsert(result.row);
          else setThread(result.row);
        }
        if (result.outcome !== "confirmed") {
          rememberArchive(cardId, target, result.outcome);
          return;
        }
        rememberArchive(cardId, target);
        if (version !== navigationVersion) return;
        if (kind === "card") {
          if (state.openCardId === cardId && state.boardStatus !== result.row.status) closeDrawer();
          if (action === "archive") showToast(tr("toastArchived"), tr("undo"), () => changeNoteStatus(result.row, "restore"), cardId);
          else showToast(tr("toastRestored"), null, null);
        } else if (kind === "thread" && action === "archive") {
          showToast(tr(record.sessionId ? "toastThreadArchived" : "toastDraftArchived"), tr("undo"), () => changeThreadStatus(result.row, "restoreThread"), cardId);
        }
      } catch (error) {
        if (!handle.signal.aborted) reportArchiveError(error, target, version);
      }
    }
    async function startArchive(target, retrying = false) {
      const { kind, record, action } = target;
      const id = kind === "card" ? record.id : record.cardId;
      const details = archiveDetails(target);
      const current = archiveRow(target);
      if (!current || !mayWriteCard(id, details.verb, void 0, details.nodeId, retrying)) return;
      if (kind !== "card" && current.sessionId !== record.sessionId) return;
      if (kind === "thread" && action === "archive" && findCard(id).pendingDiscussion?.nodeId === record.id) return;
      if (kind === "native") {
        if (!current.sessionId || current.archivedAt && !pendingThreadAction(current)) throw new Error(tr("nativeRestoreUnavailable"));
        if (!retrying && !isSessionArchived(current.sessionId)) return;
      }
      return operations.run([cardKey(id)], details, (handle) => {
        if (state.noteErrors[id]) {
          const noteErrors = { ...state.noteErrors };
          delete noteErrors[id];
          set({ noteErrors });
        }
        if (state.drawerError && state.openCardId === id) set({ drawerError: null });
        if (archiveTargets.has(id)) rememberArchive(id, target);
        return observeArchive(target, handle, false);
      });
    }
    function checkArchive(id) {
      const target = archiveTargets.get(id);
      if (!target || state.operations[cardKey(id)]) return;
      return operations.run([cardKey(id)], { ...archiveDetails(target), phase: "confirming" }, (handle) => observeArchive(target, handle, true));
    }
    async function retryArchive(id) {
      const target = archiveTargets.get(id);
      if (!target || !["unchanged", "pending", "unknown"].includes(state.archiveChecks[id]?.outcome)) return;
      if (isCardBusy(id)) return;
      if (target.kind === "native" && !isSessionArchived(target.record.sessionId)) {
        await checkArchive(id);
        if (archiveTargets.get(id) !== target || state.archiveChecks[id]?.outcome !== "unchanged") return;
      }
      const record = archiveRow(target);
      if (record && record.sessionId === target.record.sessionId) return startArchive({ ...target, record }, true);
    }
    const changeNoteStatus = (card, action) => startArchive({ kind: "card", record: card, action });
    const changeThreadStatus = (thread, verb) => startArchive({ kind: "thread", record: thread, action: verb === "archiveThread" ? "archive" : "restore" });
    const restoreNativeSession = (thread) => startArchive({ kind: "native", record: thread, action: "restore" });
    function startFork(thread) {
      const blocked2 = forkBlockReason(thread, isSessionArchived(thread.sessionId));
      if (blocked2) {
        set({ drawerError: tr(blocked2) });
        return;
      }
      set({ discussMode: "fork", forkThreadId: thread.id, drawerError: null });
    }
    function cancelFork() {
      set({ discussMode: "new", forkThreadId: null });
    }
    function startRename(thread) {
      set({ renamingThread: thread, renameDraft: thread.title, drawerError: null });
    }
    function cancelRename() {
      set({ renamingThread: null, renameDraft: "", drawerError: null });
    }
    async function saveRename() {
      const thread = state.renamingThread;
      const draft = state.renameDraft;
      const title = draft.trim();
      const version = navigationVersion;
      if (!thread || !title) return;
      const sameEditor = () => isCurrentDetail(version, thread.cardId) && state.renamingThread === thread;
      try {
        const data = await send("renameThread", { id: thread.id, title }, thread.rev);
        setThread(data.thread);
        if (!sameEditor()) return;
        if (state.renameDraft === draft) cancelRename();
        else set({ renamingThread: data.thread, drawerError: null });
      } catch (error) {
        if (error.code === "stale_revision" && error.data?.thread?.id === thread.id) {
          const latest = error.data.thread;
          setThread(latest);
          if (sameEditor()) set({ renamingThread: latest, drawerError: tr("renameConflict").replace("{title}", () => latest.title) });
          return;
        }
        reportThreadError(error, thread, version);
      }
    }
    function openSession(sessionId) {
      if (isSessionArchived(sessionId)) {
        set({ drawerError: tr("nativeSessionArchived") });
        return false;
      }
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
    function openProject(card) {
      const active = getThreadsFor(card.id).filter((thread) => !thread.archivedAt && !pendingThreadAction(thread) && !isSessionArchived(thread.sessionId));
      const target = active.find((thread) => thread.kind === "root") ?? active.find((thread) => thread.kind === "discussion" && !thread.parentThreadId && !thread.parentSessionId) ?? active[0];
      if (target) openSession(target.sessionId);
      else set({ drawerError: tr("projectNoSession") });
    }
    const attemptKey = "dsh-cardbench.discussion-attempt.v1";
    let drawerAttempts = [];
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(attemptKey));
      drawerAttempts = Array.isArray(stored) ? stored : stored?.id ? [stored] : [];
    } catch {
    }
    function saveAttempts() {
      try {
        if (drawerAttempts.length) window.sessionStorage.setItem(attemptKey, JSON.stringify(drawerAttempts));
        else window.sessionStorage.removeItem(attemptKey);
      } catch {
      }
    }
    function drawerRequestId(cardId, message, source) {
      const saved = drawerAttempts.find((a) => a?.cardId === cardId && a.message === message && a.source === source);
      if (saved) return saved.id;
      const id = newRequestId();
      drawerAttempts.push({ cardId, message, source, id });
      saveAttempts();
      return id;
    }
    function forgetAttempt(id) {
      drawerAttempts = drawerAttempts.filter((a) => a?.id !== id);
      saveAttempts();
    }
    async function submitDiscussion() {
      const write = replica.beginWrite();
      const card = findCard(state.openCardId);
      const draft = state.discussDraft;
      const message = draft.trim();
      const version = navigationVersion;
      const tabVersion = detailTabVersion;
      const sourceThreadId = state.forkThreadId;
      if (!card || !message) return;
      const forking = state.discussMode === "fork" && sourceThreadId !== null;
      if (forking) {
        const source = getThreadsFor(card.id).find((thread) => thread.id === sourceThreadId);
        const blocked2 = forkBlockReason(source, isSessionArchived(source?.sessionId));
        if (blocked2) {
          set({ drawerError: tr(blocked2) });
          return;
        }
      }
      set({ drawerError: null });
      try {
        const operationId = drawerRequestId(card.id, message, sourceThreadId);
        const payload = { cardId: card.id, message, operationId };
        if (forking) payload.sourceThreadId = sourceThreadId;
        const data = await post(ROUTES.discuss, payload);
        if (!data?.sessionId || typeof data.sessionId !== "string") throw new Error(tr("errIncompleteResponse"));
        applyBinding(data, write);
        forgetAttempt(operationId);
        if (isCurrentDetail(version, card.id) && state.discussDraft === draft && state.forkThreadId === sourceThreadId) {
          set({ discussDraft: "", discussMode: "new", forkThreadId: null });
          if (detailTabVersion === tabVersion) {
            openSession(data.sessionId);
            return;
          }
        }
        showToast(tr("discussionStarted"), tr("openDiscussion"), () => openSession(data.sessionId));
      } catch (error) {
        applyBinding(error.data, write);
        if (isCurrentDetail(version, card.id)) set({ drawerError: messageOf(error) });
        else showToast(messageOf(error), null, null);
        if (error?.data?.sessionId) {
          const sessionId = error.data.sessionId;
          showToast(tr("discussionStarted"), tr("openDiscussion"), () => {
            openSession(sessionId);
          });
        }
      }
    }
    async function recoverDiscussion(card, recovery) {
      const write = replica.beginWrite();
      const pending = card.pendingDiscussion;
      if (!pending || findCard(card.id)?.pendingDiscussion?.operationId !== pending.operationId) return;
      set({ drawerError: null });
      try {
        const data = await post(ROUTES.discuss, { cardId: card.id, operationId: pending.operationId, recovery });
        if (data?.card?.id !== card.id || recovery === "resume" && typeof data.sessionId !== "string") {
          throw new Error(tr("errIncompleteResponse"));
        }
        applyBinding(data, write);
        forgetAttempt(pending.operationId);
        if (data.sessionId) showToast(tr("discussionRecovered"), tr("openDiscussion"), () => openSession(data.sessionId));
      } catch (error) {
        applyBinding(error.data, write);
        showToast(messageOf(error), null, null);
      }
    }
    function disposeOperations() {
      if (disposed) return;
      pendingPlacements.clear();
      archiveTargets.clear();
      set({ archiveChecks: /* @__PURE__ */ Object.create(null), archiveOperations: [] });
      operations.dispose();
      replica.dispose();
      disposed = true;
      clearTimeout(toastTimer);
      stopArchiveNavigation(clientServices);
    }
    return {
      getSnapshot,
      useStore,
      set,
      load,
      showToast,
      getNodesFor,
      getThreadsFor,
      getBoardTree,
      findCard,
      readLatestTurn,
      changeView,
      changeBoardStatus,
      openCanvas,
      leavePage,
      openCard,
      closeDrawer,
      changeDetailTab,
      openSession,
      openProject,
      followSessionArchives,
      isSessionArchived,
      filterGroup,
      elements,
      KIND_ORDER: KINDS,
      splitNote,
      focusComposer,
      beginDrawerEdit,
      changeDrawerEdit,
      cancelDrawerEdit,
      startFork,
      cancelFork,
      startRename,
      cancelRename,
      planNodeDeletion,
      cardOperation,
      isCardBusy,
      isComposerBusy,
      isGroupBusy,
      mayWriteCard,
      disposeOperations,
      changeNoteStatus,
      checkArchive,
      retryArchive,
      restoreNativeSession,
      moveCard,
      archiveThread: (thread) => changeThreadStatus(thread, "archiveThread"),
      restoreThread: (thread) => changeThreadStatus(thread, "restoreThread"),
      createNote() {
        return operations.run(["composer"], { verb: "create" }, createNote);
      },
      async writeGroup(verb, payload, ifRev) {
        if (isGroupBusy()) throw new Error(tr("operationUnavailable"));
        return operations.run(["groups"], { verb }, () => writeGroup(verb, payload, ifRev));
      },
      moveToGroup(card, groupId) {
        return cardWrite([card.id], "update", () => moveToGroup(card, groupId), { required: true });
      },
      saveDrawerEdit() {
        return cardWrite([state.drawerEdit?.card.id], "update", saveDrawerEdit);
      },
      saveRename() {
        const thread = state.renamingThread;
        if (!thread || !activeNode(thread.cardId, thread.id)) return;
        return cardWrite([thread.cardId], "renameThread", saveRename, { nodeId: thread.id });
      },
      async createIdeaNode(cardId, parent, title, nodeId) {
        const parentId = parent ?? cardId;
        if (!activeNode(cardId, parentId)) throw new Error(tr("operationUnavailable"));
        return cardWrite([cardId], "createNode", () => createIdeaNode(cardId, parentId, title, nodeId), {
          required: true,
          nodeId: parentId
        });
      },
      async chatWithNode(cardId, nodeId, message, isCurrent) {
        if (!activeNode(cardId, nodeId)) throw new Error(tr("operationUnavailable"));
        return cardWrite([cardId], "discuss", () => chatWithNode(cardId, nodeId, message, isCurrent), { required: true, nodeId });
      },
      submitDiscussion() {
        return cardWrite([state.openCardId], "discuss", submitDiscussion);
      },
      recoverDiscussion(card, recovery) {
        return cardWrite([card.id], "recoverDiscussion", () => recoverDiscussion(card, recovery));
      },
      deleteNode(plan) {
        return cardWrite([plan.cardId], "deleteNode", () => deleteNode(plan), {
          required: true,
          nodeId: plan.nodeId,
          token: plan.token
        });
      },
      async changeEdge(verb, a, b, expectedRev, directed = true) {
        if (!state.supportsEdgeTypes) {
          showToast(tr("netUpdateHost"));
          return null;
        }
        if (!activeNode(a.cardId, a.nodeId) || !activeNode(b.cardId, b.nodeId)) return null;
        return cardWrite([a.cardId, b.cardId], verb, () => changeEdge(verb, a, b, expectedRev, directed));
      }
    };
  }

  // src/client/content.js
  var BlockRenderers = class {
    #components = /* @__PURE__ */ new Map();
    #listeners = /* @__PURE__ */ new Set();
    #revision = 0;
    subscribe = (listener) => {
      this.#listeners.add(listener);
      return () => this.#listeners.delete(listener);
    };
    getSnapshot = () => this.#revision;
    #changed() {
      this.#revision++;
      for (const listener of this.#listeners) listener();
    }
    register(type, component, version) {
      if (typeof type !== "string" || !type || typeof component !== "function") throw new TypeError("Expected a block type and component");
      const key = JSON.stringify([type, version]);
      if (this.#components.has(key)) throw new Error("Block renderer already registered: " + key);
      const registration = { component };
      this.#components.set(key, registration);
      this.#changed();
      return () => {
        if (this.#components.get(key) !== registration) return;
        this.#components.delete(key);
        this.#changed();
      };
    }
    get(type, version) {
      return this.#components.get(JSON.stringify([type, version]))?.component;
    }
  };
  function readNoteBlocks(body) {
    const blocks = [];
    const fences = /^```(?<language>[\w.+#-]*)[^\S\r\n]*\r?\n(?<code>[\s\S]*?)^```[^\S\r\n]*(?=\r?$)/gm;
    let textStart = 0;
    for (const match of body.matchAll(fences)) {
      if (match.index > textStart) blocks.push({ type: "text", text: body.slice(textStart, match.index) });
      const { language, code } = match.groups;
      blocks.push({ type: "code", language, text: code.replace(/\r?\n$/, "") });
      textStart = match.index + match[0].length;
      if (body.startsWith("\r\n", textStart)) textStart += 2;
      else if (body[textStart] === "\n") textStart++;
    }
    if (textStart < body.length) blocks.push({ type: "text", text: body.slice(textStart) });
    return blocks;
  }
  function createRendererBoundary(React) {
    return class RendererBoundary extends React.Component {
      state = { failed: false, block: this.props.block };
      static getDerivedStateFromProps({ block }, state) {
        return block === state.block ? null : { block, failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      render() {
        return this.state.failed ? this.props.fallback : this.props.children;
      }
    };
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
    function RawData({ block, preview }) {
      return h(
        "pre",
        { className: preview ? "cb-code cb-code-preview" : "cb-code" },
        JSON.stringify(block.data, null, preview ? void 0 : 2)
      );
    }
    let Boundary;
    function StoredBlock({ block, preview }) {
      const revision = React.useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
      const Renderer = registry.get(block.type, block.version);
      const props = { block, preview };
      let content = h(RawData, props);
      if (Renderer) {
        Boundary ??= createRendererBoundary(React);
        content = h(Boundary, { key: revision, block, fallback: content }, h(Renderer, props));
      }
      const source = block.source;
      return h(
        "div",
        { className: "cb-data-block", "data-block-id": block.id },
        h(
          "div",
          { className: "cb-data-caption" },
          block.type + " · v" + block.version,
          source && h("span", { title: source.externalId }, source.label || source.provider)
        ),
        content,
        !preview && source?.url && h("a", { className: "cb-link", href: source.url, target: "_blank", rel: "noreferrer" }, source.url)
      );
    }
    return function CardBody({ body = "", blocks = [], preview = false }) {
      const note = read(body);
      const visible = preview ? note.slice(0, 1) : note;
      const stored = preview ? blocks.slice(0, note.length ? 0 : 1) : blocks;
      return h(
        React.Fragment,
        null,
        visible.map((block, index) => h(registry.get(block.type) ?? registry.get("text"), { key: index, block, preview })),
        stored.map((block) => h(StoredBlock, { key: block.id, block, preview }))
      );
    };
  }

  // src/client/board-tree.js
  function isArchivedNode(node) {
    return Boolean(node.thread?.archivedAt) && !pendingThreadAction(node.thread);
  }
  function activeChildren(node) {
    return node.children.filter((child) => !isArchivedNode(child));
  }

  // src/client/views/operation-status.js
  var actions = {
    archive: "cardArchiving",
    restore: "cardRestoring",
    archiveThread: "nodeArchiving",
    restoreThread: "nodeRestoring",
    restoreNativeSession: "restoringNativeSession"
  };
  var outcomes = {
    running: "checkRunning",
    pending: "checkPending",
    unchanged: "checkUnchanged",
    changed: "checkChanged",
    missing: "checkMissing",
    unknown: "checkUnknown"
  };
  var verbs = {
    archive: "archive",
    restore: "restore",
    archiveThread: "treeArchiveNode",
    restoreThread: "treeRestoreNode",
    restoreNativeSession: "restoreNativeSession"
  };
  function createCardOperationStatus({ React, controller, tr }) {
    const h = React.createElement;
    return function CardOperationStatus({ card, compact = false }) {
      const [failure, setFailure] = React.useState(null);
      const operation = controller.useStore(() => controller.cardOperation(card.id));
      const check = controller.useStore((s) => s.archiveChecks?.[card.id]);
      const nodeTitle = controller.useStore((s) => check?.nodeId && s.threads.find((row) => row.id === check.nodeId)?.title);
      const checking = operation?.phase === "confirming";
      const writing = controller.isCardBusy(card.id);
      const canCheck = !writing || controller.getSnapshot().archiveOperations.includes(operation);
      let label;
      if (checking) label = "checkingArchive";
      else if (check && !writing) label = outcomes[check.outcome] || "checkUnknown";
      else if (operation) label = actions[operation.verb] || "cardWriting";
      else if (card.pendingAction) label = "syncPending";
      const error = failure?.id === card.id && failure.message;
      if (!label && !error) return null;
      async function act(callback) {
        setFailure(null);
        try {
          await callback(card.id);
        } catch (reason) {
          setFailure({ id: card.id, message: reason?.message || tr("errGeneric") });
        }
      }
      const target = check?.nodeId && check.nodeId !== card.id ? nodeTitle ?? check.nodeId : card.title;
      return h(
        "div",
        { className: "cb-operation-status" },
        label && h("span", { role: "status" }, !compact && check && verbs[check.verb] ? tr(verbs[check.verb]) + " · " + target + " — " : "", tr(label)),
        error && h("p", { className: "cb-note-error", role: "alert" }, error),
        !compact && check && h(
          "div",
          { className: "cb-operation-actions" },
          h("button", {
            type: "button",
            className: "cb-link",
            disabled: !canCheck,
            onClick: () => void act(controller.checkArchive)
          }, tr("checkArchiveAgain")),
          ["pending", "unchanged", "unknown"].includes(check.outcome) && h("button", {
            type: "button",
            className: "cb-link",
            disabled: writing,
            onClick: () => void act(controller.retryArchive)
          }, tr("retryArchiveRequest"))
        )
      );
    };
  }

  // src/client/views/notes.js
  function createNoteViews({ React, controller, tr, format, CardBody, DragHandle, GroupPicker }) {
    const h = React.createElement;
    const {
      set,
      useStore,
      splitNote,
      createNote,
      openCard,
      changeNoteStatus,
      elements
    } = controller;
    const { kindColor } = format;
    const NotePreview = React.memo(CardBody);
    const CardOperationStatus = createCardOperationStatus({ React, controller, tr });
    function Composer() {
      const s = useStore();
      const { title, sizeError } = splitNote(s.composer);
      const ready = Boolean(title) && !sizeError;
      const posting = controller.isComposerBusy();
      function submit() {
        if (posting || !ready) return;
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
          "aria-describedby": sizeError ? "cb-composer-limit" : "cb-composer-keys",
          "aria-invalid": sizeError ? true : void 0,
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
        sizeError && h("p", { id: "cb-composer-limit", role: "status", className: "cb-note-error" }, sizeError),
        h(
          "div",
          { className: "cb-chips" },
          h(GroupPicker, { mode: "composer", value: s.composerKind, onChange: (composerKind) => set({ composerKind }) }),
          h("span", { id: "cb-composer-keys", className: "cb-composer-keys" }, tr("composerKeys")),
          h("button", {
            type: "button",
            className: "cb-btn cb-btn-primary",
            disabled: posting || !ready,
            title: tr("stick"),
            onClick: submit
          }, tr("stick"))
        )
      );
    }
    function RestoreNoteButton({ card, className, busy, onRestore }) {
      return h("button", {
        type: "button",
        className,
        disabled: busy || !controller.mayWriteCard(card.id, "restore"),
        title: card.pendingDiscussion ? tr("pendingDiscussion") : void 0,
        onClick: () => {
          onRestore?.();
          void changeNoteStatus(card, "restore");
        }
      }, tr(card.pendingAction === "restore" ? "retryRestore" : "restore"));
    }
    function NoteStatusError({ card, error }) {
      const message = error;
      return message ? h("p", { className: "cb-note-error", role: "alert" }, message) : null;
    }
    function OutlineButton({ card }) {
      const count = activeChildren(controller.getBoardTree(card).root).length;
      if (!count) return null;
      return h(
        "button",
        {
          type: "button",
          className: "cb-child-count",
          "data-child-outline": card.id,
          title: tr("treeOutline"),
          onClick: () => openCard(card.id, { cardId: card.id, nodeId: card.id })
        },
        tr("childCount").replace("{n}", String(count))
      );
    }
    function NoteCard({
      card,
      threads,
      busy,
      canMove,
      error,
      timeLabel,
      localeKey,
      groupId,
      groupName,
      compact = false,
      canvas = false,
      current = false,
      titleButton,
      headerAction,
      footerAction
    }) {
      const activeThreads = threads.filter((thread) => thread.sessionId && !thread.archivedAt).length;
      const activate = titleButton?.onClick ?? (() => {
        if (!current) openCard(card.id);
      });
      const outline = !canvas && card.status === "active" && threads.length > 0 && h(OutlineButton, { card });
      return h(
        "article",
        {
          "data-cb-card": card.id,
          className: compact ? "cb-note cb-note-compact" : "cb-note",
          "data-current": current || void 0,
          style: { "--cb-kind": kindColor(groupId) },
          "aria-label": card.title,
          onClick: (event) => {
            const control = event.target.closest('button, a, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="link"], [tabindex]');
            if (event.defaultPrevented || control && event.currentTarget.contains(control)) return;
            activate();
          }
        },
        h(
          "div",
          { className: "cb-note-head" },
          h(
            "h2",
            { className: "cb-note-title" },
            h("button", {
              type: "button",
              className: "cb-note-open",
              "aria-current": current ? "true" : void 0,
              onClick: activate,
              ...titleButton
            }, card.title)
          ),
          headerAction,
          (!canvas || canMove) && h(DragHandle, {
            canvas,
            label: tr(canvas ? "canvasMove" : "moveCard").replace("{title}", () => card.title)
          })
        ),
        !compact && (card.body || card.blocks?.length) ? h(NotePreview, { body: card.body, blocks: card.blocks, preview: true, localeKey }) : null,
        compact && outline,
        !compact && h(NoteStatusError, { card, error }),
        h(CardOperationStatus, { card, compact: true }),
        h(
          "div",
          { className: "cb-note-foot" },
          h("span", { className: "cb-kind" }, groupName),
          footerAction || !compact && outline,
          h("time", { dateTime: card.updatedAt }, timeLabel),
          activeThreads > 0 ? h("span", { className: "cb-thread-count" }, tr("threadCount").replace("{n}", String(activeThreads))) : null,
          !compact && card.status === "archived" && card.pendingAction !== "archive" && h(RestoreNoteButton, { card, className: "cb-icon-btn cb-note-restore", busy })
        )
      );
    }
    return { Composer, NoteCard: React.memo(NoteCard), RestoreNoteButton, NoteStatusError, CardOperationStatus, GroupPicker };
  }

  // src/client/views/discussion-recovery.js
  function createDiscussionRecovery({ React, controller, tr }) {
    const h = React.createElement;
    return function DiscussionRecovery({ card }) {
      const pending = card.pendingDiscussion;
      const [confirm, setConfirm] = React.useState(false);
      controller.useStore((s) => s.operations);
      const busy = controller.isCardBusy(card.id);
      const uncertainFork = pending.mode === "fork" && pending.phase === "allocating";
      return h(
        "section",
        { className: "cb-recovery", "aria-label": tr("pendingDiscussion") },
        h("strong", null, tr("pendingDiscussion")),
        h("p", null, tr(uncertainFork ? "checkFork" : pending.phase === "rejected" ? "promptRejected" : "continuePending")),
        h(
          "div",
          { className: "cb-drawer-actions" },
          !uncertainFork && h("button", {
            type: "button",
            className: "cb-btn cb-btn-primary",
            disabled: busy,
            onClick: () => void controller.recoverDiscussion(card, "resume")
          }, tr("resumeAttempt")),
          h("button", { type: "button", className: "cb-btn", disabled: busy, onClick: () => {
            if (confirm) {
              setConfirm(false);
              void controller.recoverDiscussion(card, "dismiss");
            } else setConfirm(true);
          } }, tr(confirm ? "confirmDismiss" : "dismissAttempt")),
          confirm && h("button", { type: "button", className: "cb-link", onClick: () => setConfirm(false) }, tr("cancel"))
        )
      );
    };
  }

  // src/client/views/thread-recovery.js
  function createThreadRecovery({ React, tr }) {
    const h = React.createElement;
    return function ThreadRecovery({ action, title, busy, onArchive, onRestore }) {
      const archiving = action === "archive";
      const status = tr(archiving ? "nodeArchivePending" : "nodeRestorePending");
      return h(
        "section",
        { className: "cb-recovery", "aria-label": title ? title + " · " + status : status },
        title && h("strong", null, title),
        h("p", { role: "status" }, status),
        h(
          "div",
          { className: "cb-drawer-actions" },
          h("button", {
            type: "button",
            className: "cb-btn cb-btn-primary",
            disabled: busy,
            onClick: archiving ? onArchive : onRestore
          }, tr(archiving ? "finishNodeArchive" : "finishNodeRestore")),
          h("button", {
            type: "button",
            className: "cb-btn",
            disabled: busy,
            onClick: archiving ? onRestore : onArchive
          }, tr(archiving ? "cancelNodeArchive" : "cancelNodeRestore"))
        )
      );
    };
  }

  // src/client/views/board-icon.js
  var paths = {
    board: "M4 4h7v9H4z M14 4h6v5h-6z M14 12h6v8h-6z M4 16h7v4H4z",
    tree: "M4 3.5h5v5H4z M15 10h5v5h-5z M15 17.5h5v5h-5z M6.5 8.5v9a2.5 2.5 0 0 0 2.5 2.5h6 M6.5 12.5H15",
    archive: "M3.5 4.5h17v4h-17z M5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-10 M10 12.5h4",
    back: "m10 5-7 7 7 7 M3 12h17",
    refresh: "M20 9a8 8 0 1 0 .2 5 M20 4.5V9h-4.5",
    versions: "M12 3v11m-4-4 4 4 4-4 M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
    search: "M15.5 15.5 21 21 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0z",
    pencil: "m4 16-1 5 5-1L20 8l-4-4z M13.5 6.5l4 4",
    chevronDown: "m6 9 6 6 6-6",
    chevronRight: "m9 6 6 6-6 6",
    open: "M13 5h6v6 M19 5l-9 9 M9 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3",
    settings: "M3 7h6m4 0h8M3 17h10m4 0h4 M9 4v6h4V4z M13 14v6h4v-6z",
    grid: "M4 4h6.5v6.5H4z M13.5 4H20v6.5h-6.5z M4 13.5h6.5V20H4z M13.5 13.5H20V20h-6.5z",
    split: "M3 4.5h18v15H3z M14.5 4.5v15 M14.5 12H21",
    canvas: "M3 4h9v7H3z M14 8h7v7h-7z M6 15h6v5H6z",
    note: "M6 3.5h12A1.5 1.5 0 0 1 19.5 5v9.5l-6 6H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5z M13.5 20v-4a1.5 1.5 0 0 1 1.5-1.5h4 M8 8h8 M8 11.5h5"
  };
  function createBoardIcon(React) {
    return function BoardIcon({ name, size = 18 }) {
      return React.createElement("svg", {
        className: "cb-glyph",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.7,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true
      }, React.createElement("path", { d: paths[name] }));
    };
  }

  // src/client/views/detail.js
  function createDetailView({ React, controller, tr, format, CardBody, notes, IdeaTree }) {
    const h = React.createElement;
    const {
      getSnapshot,
      set,
      useStore,
      closeDrawer,
      beginDrawerEdit,
      changeDrawerEdit,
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
      getNodesFor
    } = controller;
    const { groupLabel, kindColor, relTime } = format;
    const { RestoreNoteButton, NoteStatusError, CardOperationStatus, GroupPicker } = notes;
    const Icon = createBoardIcon(React);
    const Recovery = createDiscussionRecovery({ React, controller, tr });
    const ThreadRecovery = createThreadRecovery({ React, tr });
    function CardActions({ card, busy, hasSessions, showStatusAction }) {
      const [expanded, setExpanded] = React.useState(false);
      const container = React.useRef(null);
      const trigger = React.useRef(null);
      const dialog = React.useRef(null);
      const archive = card.pendingAction ? card.pendingAction === "archive" : card.status === "active";
      const archiveDisabled = busy || !controller.mayWriteCard(card.id, "archive");
      const title = tr("archiveNoteQuestion").replace("{title}", () => card.title);
      const descriptionId = "cb-archive-description-" + card.id;
      React.useEffect(() => {
        if (!expanded) return;
        const element = container.current;
        const doc = element.ownerDocument;
        const outside = (event) => {
          if (!element.contains(event.target)) setExpanded(false);
        };
        doc.addEventListener("pointerdown", outside, true);
        return () => doc.removeEventListener("pointerdown", outside, true);
      }, [expanded]);
      function dismiss() {
        setExpanded(false);
        trigger.current.focus({ preventScroll: true });
      }
      function confirmArchive() {
        if (archiveDisabled || !dialog.current.open) return;
        dialog.current.close();
        void controller.changeNoteStatus(card, "archive");
      }
      const menuId = "cb-card-actions-" + card.id;
      return h(
        React.Fragment,
        null,
        h(
          "div",
          {
            ref: container,
            className: "cb-card-actions",
            onBlur: (event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
            },
            onKeyDown: (event) => {
              if (expanded && event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                dismiss();
              }
            }
          },
          h(
            "button",
            {
              ref: trigger,
              type: "button",
              className: "cb-btn cb-more-trigger",
              "aria-expanded": expanded,
              "aria-controls": expanded ? menuId : void 0,
              onClick: () => setExpanded(!expanded)
            },
            tr("more"),
            h(Icon, { name: "chevronDown", size: 14 })
          ),
          expanded && h(
            "div",
            { id: menuId, className: "cb-card-action-list" },
            showStatusAction && (archive ? h(
              "button",
              {
                type: "button",
                className: "cb-btn cb-archive-trigger",
                disabled: archiveDisabled,
                title: card.pendingDiscussion ? tr("pendingDiscussion") : void 0,
                "aria-haspopup": "dialog",
                onClick: () => {
                  dismiss();
                  dialog.current.showModal();
                }
              },
              tr(card.pendingAction === "archive" ? "retryArchive" : "archive")
            ) : h(RestoreNoteButton, { card, busy, className: "cb-btn", onRestore: dismiss })),
            h("button", {
              type: "button",
              className: "cb-btn cb-delete-trigger",
              disabled: !controller.mayWriteCard(card.id, "deleteNode"),
              "aria-haspopup": "dialog",
              onClick: () => {
                dismiss();
                set({ deleteTarget: { cardId: card.id, nodeId: card.id, title: card.title } });
              }
            }, tr("permanentDelete"))
          )
        ),
        showStatusAction && archive && h(
          "dialog",
          {
            ref: dialog,
            className: "cb-archive-dialog",
            role: "alertdialog",
            "aria-label": title,
            "aria-describedby": descriptionId,
            // The native modal owns Escape and Tab while the board remains open underneath.
            onKeyDown: (event) => event.stopPropagation()
          },
          h("h3", null, title),
          h("p", { id: descriptionId }, tr(hasSessions ? "archiveNoteSessionsHint" : "archiveNoteHint")),
          h(
            "div",
            { className: "cb-confirm-actions" },
            h("button", { type: "button", className: "cb-btn", onClick: () => dialog.current.close() }, tr("cancel")),
            h("button", { type: "button", className: "cb-btn cb-btn-primary", disabled: archiveDisabled, onClick: confirmArchive }, tr("confirmArchiveNote"))
          )
        )
      );
    }
    function DetailTitle({ card, edit, readOnly, busy }) {
      const trigger = React.useRef(null);
      const editor = React.useRef(null);
      const editing = edit?.field === "title" && !readOnly;
      const returnFocus = React.useRef(false);
      React.useEffect(() => {
        if (!editing) {
          const button = trigger.current;
          if (returnFocus.current && button && button.ownerDocument.activeElement === button.ownerDocument.body) {
            button.focus({ preventScroll: true });
          }
          returnFocus.current = false;
          return;
        }
        returnFocus.current = true;
        const area = editor.current;
        const doc = area.ownerDocument;
        let pressedInside = false;
        function rememberPress(event) {
          pressedInside = event.composedPath().includes(area);
        }
        function cancelOutside(event) {
          if (event.composedPath().includes(area) || event.detail > 0 && pressedInside) return;
          if (controller.isCardBusy(card.id)) return;
          returnFocus.current = false;
          cancelDrawerEdit();
        }
        doc.addEventListener("pointerdown", rememberPress, true);
        doc.addEventListener("click", cancelOutside, true);
        return () => {
          doc.removeEventListener("pointerdown", rememberPress, true);
          doc.removeEventListener("click", cancelOutside, true);
        };
      }, [editing]);
      if (!editing) {
        return h(
          "h2",
          { className: "cb-drawer-title", "aria-label": card.title },
          readOnly || edit ? card.title : h("button", {
            ref: trigger,
            type: "button",
            className: "cb-title-trigger",
            disabled: busy,
            title: tr("editTitle"),
            "aria-label": card.title + " · " + tr("editTitle"),
            onClick: () => beginDrawerEdit(card, "title")
          }, h("span", null, card.title), h(Icon, { name: "pencil", size: 16 }))
        );
      }
      return h(
        "div",
        {
          ref: editor,
          className: "cb-title-editor",
          onKeyDown: (event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              if (!busy) cancelDrawerEdit();
            } else if (event.key === "Enter" && event.target.tagName === "INPUT") {
              event.preventDefault();
              void saveDrawerEdit();
            }
          }
        },
        h("input", {
          type: "text",
          "aria-label": tr("cardTitle"),
          value: edit.value,
          autoFocus: true,
          maxLength: MAX_TITLE,
          onFocus: (event) => event.target.select(),
          onChange: (event) => changeDrawerEdit({ value: event.target.value })
        }),
        h("button", { type: "button", className: "cb-btn cb-btn-primary", disabled: busy || !edit.value.trim(), onClick: saveDrawerEdit }, tr("save")),
        h("button", { type: "button", className: "cb-btn", disabled: busy, onClick: cancelDrawerEdit }, tr("cancel"))
      );
    }
    function DrawerEditor() {
      const s = useStore();
      const busy = !controller.mayWriteCard(s.drawerEdit.card.id, "update");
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
          "aria-label": tr("description"),
          className: "cb-edit-textarea",
          rows: 8,
          value: s.drawerEdit.value,
          maxLength: MAX_BODY,
          onChange: (event) => changeDrawerEdit({ value: event.target.value }),
          onKeyDown: (event) => {
            if (event.nativeEvent?.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              if (!busy) cancelDrawerEdit();
            } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void saveDrawerEdit();
            }
          }
        }),
        h(
          "div",
          { className: "cb-chips" },
          h(GroupPicker, { mode: "edit", value: s.drawerEdit.kind, onChange: (kind) => changeDrawerEdit({ kind }) }),
          h(
            "div",
            { className: "cb-actions-edit" },
            h("button", { type: "button", className: "cb-btn", disabled: busy, onClick: cancelDrawerEdit }, tr("cancel")),
            h("button", {
              type: "button",
              className: "cb-btn cb-btn-primary",
              disabled: busy,
              onClick: saveDrawerEdit
            }, tr("save"))
          )
        )
      );
    }
    function Description({ card, editing, editable, busy }) {
      const pencil = React.useRef(null);
      const wasEditing = React.useRef(false);
      React.useLayoutEffect(() => {
        const button = pencil.current;
        if (wasEditing.current && !editing && button?.disabled) return;
        if (wasEditing.current && !editing && button && button.ownerDocument.activeElement === button.ownerDocument.body) {
          button.focus({ preventScroll: true });
        }
        wasEditing.current = editing;
      }, [editing, busy]);
      const heading = "cb-description-" + card.id;
      return h(
        "section",
        { className: "cb-description", "aria-labelledby": heading },
        h(
          "div",
          { className: "cb-description-head" },
          h("h3", { id: heading, className: "cb-section-title" }, tr("description")),
          editable && !editing && h("button", {
            ref: pencil,
            type: "button",
            className: "cb-icon-btn cb-description-edit",
            disabled: busy,
            "aria-label": tr("editDescription"),
            title: tr("editDescription"),
            onClick: () => beginDrawerEdit(card, "body")
          }, h(Icon, { name: "pencil", size: 16 }))
        ),
        editing ? h(DrawerEditor) : card.body || card.blocks?.length ? h(CardBody, { body: card.body, blocks: card.blocks }) : h("p", { className: "cb-description-empty" }, tr("emptyDescription"))
      );
    }
    function ThreadRow({ thread, archived, readOnly, allowOpen }) {
      const s = useStore();
      const busy = !controller.mayWriteCard(thread.cardId, "renameThread");
      const nodeBusy = (verb) => !controller.mayWriteCard(thread.cardId, verb, void 0, thread.id);
      const sessionArchived = s.archivedSessionIds?.has(thread.sessionId);
      const [restoring, setRestoring] = React.useState(false);
      const [restoreError, setRestoreError] = React.useState("");
      async function restoreSession() {
        setRestoring(true);
        setRestoreError("");
        try {
          await controller.restoreNativeSession(thread);
        } catch (error) {
          setRestoreError(error?.message || tr("errGeneric"));
        } finally {
          setRestoring(false);
        }
      }
      if (readOnly) {
        return h(
          "div",
          { className: "cb-thread" },
          allowOpen && !archived && !sessionArchived && thread.sessionId ? h("button", {
            type: "button",
            className: "cb-link",
            onClick: () => openSession(thread.sessionId)
          }, thread.title) : h("span", { className: "cb-thread-title" }, thread.title),
          h("span", { className: "cb-thread-time" }, relTime(thread.createdAt))
        );
      }
      const pending = pendingThreadAction(thread);
      if (pending) {
        return h(ThreadRecovery, {
          action: pending,
          title: thread.title,
          busy: nodeBusy("archiveThread"),
          onArchive: () => void archiveThread(thread),
          onRestore: () => void restoreThread(thread)
        });
      }
      if (s.renamingThread?.id === thread.id) {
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
                void saveRename();
              }
            }
          }),
          h("button", { type: "button", className: "cb-icon-btn", disabled: busy, onClick: () => void saveRename() }, tr("save")),
          h("button", { type: "button", className: "cb-icon-btn", onClick: cancelRename }, tr("cancel"))
        );
      }
      const row = h(
        "div",
        { className: archived ? "cb-thread cb-thread-archived" : "cb-thread" },
        h(
          "button",
          {
            type: "button",
            className: "cb-thread-open",
            title: tr(archived ? "treeArchived" : sessionArchived ? "nativeSessionArchived" : "openDiscussion"),
            disabled: archived || sessionArchived,
            onClick: () => openSession(thread.sessionId)
          },
          h("span", { className: "cb-thread-dot", "aria-hidden": "true" }),
          h(
            "span",
            { className: "cb-thread-caption" },
            h("span", { className: "cb-thread-title" }, thread.title),
            sessionArchived && !archived && h("span", { className: "cb-thread-time" }, tr("nativeSessionArchived"))
          ),
          !sessionArchived && h("span", { className: "cb-thread-time" }, relTime(thread.createdAt))
        ),
        archived ? h("button", { type: "button", className: "cb-icon-btn", disabled: nodeBusy("restoreThread"), onClick: () => void restoreThread(thread) }, tr("restore")) : h(
          React.Fragment,
          null,
          sessionArchived || restoring ? h("button", {
            type: "button",
            className: "cb-icon-btn",
            disabled: nodeBusy("restoreNativeSession") || restoring,
            "aria-busy": restoring || void 0,
            onClick: restoreSession
          }, tr(restoring ? "restoringNativeSession" : "restoreNativeSession")) : h("button", {
            type: "button",
            className: "cb-icon-btn",
            title: tr("forkThread"),
            "aria-label": tr("forkThread"),
            disabled: busy,
            onClick: () => startFork(thread)
          }, tr("forkThread")),
          h("button", {
            type: "button",
            className: "cb-icon-btn",
            title: tr("renameThread"),
            "aria-label": tr("renameThread"),
            disabled: busy || restoring,
            onClick: () => startRename(thread)
          }, tr("renameThread")),
          h("button", {
            type: "button",
            className: "cb-icon-btn",
            title: tr("archiveThread"),
            "aria-label": tr("archiveThread"),
            disabled: nodeBusy("archiveThread") || restoring,
            onClick: () => void archiveThread(thread)
          }, tr("archive"))
        )
      );
      return h(
        React.Fragment,
        null,
        row,
        sessionArchived && restoreError && h("p", { className: "cb-drawer-error", role: "alert" }, restoreError)
      );
    }
    function DetailTabs({ card, outline, onChange }) {
      const current = outline ? "outline" : "overview";
      function handleKey(event) {
        let next;
        if (event.key === "Home") next = "overview";
        else if (event.key === "End") next = "outline";
        else if (event.key === "ArrowLeft" || event.key === "ArrowRight") next = outline ? "overview" : "outline";
        else return;
        event.preventDefault();
        event.currentTarget.querySelector('[data-detail-tab="' + next + '"]').focus();
        onChange(next);
      }
      return h(
        "div",
        { className: "cb-detail-tabs", role: "tablist", "aria-label": card.title, onKeyDown: handleKey },
        ["overview", "outline"].map((tab) => h("button", {
          key: tab,
          type: "button",
          role: "tab",
          className: "cb-tab",
          "data-detail-tab": tab,
          id: "cb-tab-" + tab + "-" + card.id,
          "aria-controls": "cb-panel-" + tab + "-" + card.id,
          "aria-selected": tab === current,
          tabIndex: tab === current ? 0 : -1,
          onClick: () => onChange(tab)
        }, tr(tab === "outline" ? "treeOutline" : "cardOverview")))
      );
    }
    function Drawer({ card, inline = false, onOpenCanvas, initialTarget, onTargetRead }) {
      const s = useStore();
      const sheet = React.useRef(null);
      const closeButton = React.useRef(null);
      const cardId = card?.id;
      const outline = s.detailTab === "outline";
      const [selectedNode, setSelectedNode] = React.useState(initialTarget?.nodeId ?? cardId);
      const destination = outline ? selectedNode : cardId;
      const returning = s.canvasReturn?.cardId === cardId && s.canvasReturn.nodeId === destination;
      const [hasOpenedOutline, setHasOpenedOutline] = React.useState(outline);
      const fromNode = React.useRef(Boolean(initialTarget));
      function changeTab(tab) {
        if (tab === "outline") setHasOpenedOutline(true);
        controller.changeDetailTab(tab);
      }
      React.useEffect(() => {
        const panel = sheet.current;
        if (inline || !panel) return;
        const doc = panel.ownerDocument;
        const board = controller.elements.board;
        const tile = board?.querySelector('[data-cb-card="' + CSS.escape(cardId) + '"]');
        const origin = initialTarget?.nodeId;
        const nodeOpener = origin && (board?.querySelector('[data-canvas-open="' + CSS.escape(cardId + "/" + origin) + '"]') || origin === cardId && tile?.querySelector("[data-child-outline]"));
        const opener = nodeOpener || tile?.querySelector(".cb-note-open");
        if (!fromNode.current) closeButton.current.focus({ preventScroll: true });
        return () => {
          const next = getSnapshot();
          if (next.canvasTarget || next.view === "split" || next.openCardId !== null || !board?.isConnected) return;
          if (doc.activeElement !== doc.body && !panel.contains(doc.activeElement)) return;
          const nextFocus = opener?.isConnected ? opener : board.querySelector(".cb-note-open") || board.closest(".cb-root")?.querySelector(".cb-search");
          nextFocus?.focus({ preventScroll: true });
        };
      }, [cardId, inline]);
      function handleSheetKey(event) {
        if (event.key !== "Tab" || event.defaultPrevented) return;
        const controls = [...event.currentTarget.querySelectorAll('button, input, textarea, select, a[href], [tabindex], summary, [contenteditable="true"]')].filter((element) => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && event.target === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && event.target === last) {
          event.preventDefault();
          first.focus();
        }
      }
      if (!card) return null;
      const busy = controller.isCardBusy(card.id);
      const check = s.archiveChecks?.[card.id];
      const retryInStatus = check && !check.nodeId && check.outcome !== "changed" && check.outcome !== "missing";
      const readOnly = card.status !== "active" || Boolean(card.pendingAction);
      const busyEdit = !controller.mayWriteCard(card.id, "update");
      const edit = s.drawerEdit?.card.id === card.id && !readOnly ? s.drawerEdit : null;
      const nodes = getNodesFor(card.id);
      const threads = nodes.filter((thread) => thread.sessionId || pendingThreadAction(thread));
      const activeThreads = threads.filter((thread) => !thread.archivedAt || pendingThreadAction(thread));
      const archivedThreads = threads.filter((thread) => thread.archivedAt && !pendingThreadAction(thread));
      const forkSource = s.discussMode === "fork" ? threads.find((thread) => thread.id === s.forkThreadId) : null;
      const forkBlocked = forkBlockReason(forkSource, s.archivedSessionIds?.has(forkSource?.sessionId));
      const discussionHint = forkBlocked ? tr(forkBlocked) : s.discussMode === "fork" ? tr("forkHint") : !card.projectPath && tr("discussHintUpgrade");
      return h(
        React.Fragment,
        null,
        !inline && h("div", { className: "cb-drawer-backdrop", onClick: closeDrawer }),
        h(
          inline ? "section" : "aside",
          {
            ref: sheet,
            onKeyDown: inline ? void 0 : handleSheetKey,
            className: inline ? "cb-detail" : "cb-drawer",
            id: inline ? "cb-main-detail" : void 0,
            role: inline ? "region" : "dialog",
            "aria-label": card.title,
            style: { "--cb-kind": kindColor(cardGroupId(card, s.groups)) }
          },
          h(
            "header",
            { className: "cb-drawer-head" },
            h(
              "div",
              { className: "cb-drawer-titles" },
              h(DetailTitle, { key: card.id, card, edit, readOnly, busy: busyEdit }),
              edit?.field === "title" && s.drawerError && h("div", { className: "cb-drawer-error", role: "alert" }, s.drawerError),
              h(
                "div",
                { className: "cb-drawer-meta" },
                !readOnly && !edit ? h(GroupPicker, { mode: "card", value: cardGroupId(card, s.groups), card }) : h("span", { className: "cb-kind" }, groupLabel(cardGroupId(card, s.groups), s.groups)),
                h("time", { dateTime: card.updatedAt }, relTime(card.updatedAt))
              )
            ),
            !inline && h("button", {
              ref: closeButton,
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
            edit?.field !== "body" && h(
              "div",
              { className: "cb-note-tools" },
              h(DetailTabs, { card, outline, onChange: changeTab }),
              card.status === "active" && h("button", {
                type: "button",
                className: "cb-btn",
                onClick: () => onOpenCanvas(card.id, destination)
              }, tr(returning ? "backToCanvas" : "openCanvas")),
              h(CardActions, { key: card.id, card, busy, showStatusAction: !retryInStatus, hasSessions: threads.some((thread) => thread.sessionId) })
            ),
            h(NoteStatusError, { card, error: s.noteErrors[card.id] }),
            h(CardOperationStatus, { card }),
            card.pendingDiscussion && h(Recovery, { key: card.pendingDiscussion.operationId, card }),
            s.drawerError && edit?.field !== "title" && h("div", { className: "cb-drawer-error", role: "alert" }, s.drawerError),
            h(
              "div",
              {
                className: "cb-outline-panel",
                role: "tabpanel",
                hidden: !outline,
                id: "cb-panel-outline-" + card.id,
                "aria-labelledby": "cb-tab-outline-" + card.id
              },
              (outline || hasOpenedOutline) && h(IdeaTree, { key: s.outlineVisit, card, threads: nodes, active: outline, initialTarget, onTargetRead, onSelectNode: setSelectedNode })
            ),
            h(
              "div",
              {
                className: "cb-overview-panel",
                role: "tabpanel",
                hidden: outline,
                id: "cb-panel-overview-" + card.id,
                "aria-label": tr("cardOverview")
              },
              h(Description, { key: card.id, card, editing: edit?.field === "body", editable: !readOnly, busy: busyEdit }),
              threads.length > 0 && h(
                "section",
                { className: "cb-detail-threads" },
                h("h3", { className: "cb-section-title" }, tr("discussions")),
                activeThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, readOnly, allowOpen: card.status === "active" })),
                archivedThreads.length > 0 ? h("button", {
                  type: "button",
                  className: "cb-link",
                  "aria-expanded": s.showArchivedThreads,
                  onClick: () => set({ showArchivedThreads: !getSnapshot().showArchivedThreads })
                }, s.showArchivedThreads ? tr("hideArchived") : tr("showArchived").replace("{n}", String(archivedThreads.length))) : null,
                s.showArchivedThreads ? archivedThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, archived: true, readOnly })) : null
              ),
              card.projectPath && h(
                "div",
                { className: "cb-project-actions" },
                h(
                  "details",
                  { key: card.id, className: "cb-project-details" },
                  h("summary", null, tr("projectPath")),
                  h("div", { className: "cb-project-path" }, card.projectPath)
                ),
                !readOnly && h("button", { type: "button", className: "cb-link", onClick: () => void openProject(card) }, tr("openProject"))
              )
            )
          ),
          !outline && !readOnly && !card.pendingDiscussion && h(
            "footer",
            { className: "cb-drawer-foot" },
            s.discussMode === "fork" && s.forkThreadId !== null ? h(
              "div",
              { className: "cb-fork-chip" },
              h("span", { className: "cb-fork-chip-text" }, tr("forkFrom").replace("{title}", () => forkSource?.title ?? "")),
              h("button", {
                type: "button",
                className: "cb-icon-btn",
                title: tr("cancel"),
                "aria-label": tr("cancel"),
                onClick: cancelFork
              }, "✕")
            ) : null,
            h(
              "label",
              { className: "cb-discuss-field" },
              h("span", { className: "cb-section-title" }, tr(forkSource ? "treeFirstMessage" : "discussLabel")),
              h("textarea", {
                className: "cb-textarea cb-drawer-input",
                rows: 2,
                value: s.discussDraft,
                placeholder: tr("discussPlaceholder"),
                title: tr("discussKeys"),
                "aria-keyshortcuts": "Enter Shift+Enter",
                onChange: (event) => set({ discussDraft: event.target.value }),
                onKeyDown: (event) => {
                  if (event.nativeEvent?.isComposing) return;
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    if (!forkBlocked) void submitDiscussion();
                  }
                }
              })
            ),
            h(
              "div",
              { className: "cb-drawer-foot-row" },
              discussionHint && h("span", { className: "cb-muted cb-small" }, discussionHint),
              h("button", {
                type: "button",
                className: "cb-btn cb-btn-primary",
                disabled: !controller.mayWriteCard(card.id, "discuss") || Boolean(forkBlocked) || s.discussDraft.trim().length === 0,
                onClick: () => void submitDiscussion()
              }, controller.cardOperation(card.id)?.verb === "discuss" ? tr("starting") : s.discussMode === "fork" ? tr("startFork") : tr("startDiscussion"))
            )
          )
        )
      );
    }
    return Drawer;
  }

  // src/client/views/groups.js
  function createGroupPicker({ React, controller, tr, format }) {
    const h = React.createElement;
    return function GroupPicker({ value, mode, onChange, card }) {
      const s = controller.useStore();
      const [page, setPage] = React.useState(null);
      const [base, setBase] = React.useState(null);
      const [name, setName] = React.useState("");
      const [error, setError] = React.useState("");
      const trigger = React.useRef(null);
      const pop = React.useRef(null);
      const latest = React.useRef(0);
      const managed = React.useRef(false);
      const originalCard = React.useRef(null);
      const available = s.groups.filter((group) => !group.deleted);
      const label = (id) => format.groupLabel(id, s.groups);
      const isFilter = mode === "filter";
      const cardBusy = card && !controller.mayWriteCard(card.id, "update");
      const groupBusy = controller.isGroupBusy();
      const heading = tr(isFilter ? "filterGroups" : "chooseGroup");
      const counts = React.useMemo(() => {
        const byGroup = /* @__PURE__ */ new Map();
        if (!page || !isFilter && page !== "delete") return byGroup;
        for (const card2 of s.cards) {
          for (const id of [ALL_GROUPS, cardGroupId(card2, s.groups)]) {
            const count = byGroup.get(id) ?? { active: 0, archived: 0 };
            count[card2.status]++;
            byGroup.set(id, count);
          }
        }
        return byGroup;
      }, [page, isFilter, s.cards, s.groups]);
      function enter(next) {
        latest.current++;
        setError("");
        setPage(next);
      }
      function close(focus = true) {
        enter(null);
        if (focus) trigger.current?.focus();
      }
      async function choose(id) {
        const version = latest.current;
        if (mode === "card") {
          try {
            if (!controller.mayWriteCard(originalCard.current.id, "update")) return;
            if (id !== value) await controller.moveToGroup(originalCard.current, id);
          } catch (reason) {
            if (version !== latest.current) return;
            if (reason.data?.card) originalCard.current = reason.data.card;
            setError(reason.code === "stale_revision" ? tr("errStale") : reason.message);
            return;
          }
          if (version !== latest.current) return;
        } else onChange(id);
        close();
        if (mode === "composer") controller.focusComposer();
      }
      function edit(group) {
        setBase(group);
        setName(group ? label(group.id) : "");
        managed.current = page === "manage";
        enter(group ? "rename" : "create");
      }
      function back() {
        if (page === "select") close();
        else if (page === "delete") enter("rename");
        else if (page === "manage") enter("select");
        else enter(managed.current ? "manage" : "select");
      }
      React.useEffect(() => () => {
        latest.current++;
      }, []);
      React.useLayoutEffect(() => {
        const panel = pop.current;
        if (!panel) return;
        panel.showPopover?.();
        const anchor = trigger.current;
        function position() {
          const rect = anchor.getBoundingClientRect();
          const bounds = anchor.closest(".cb-root").getBoundingClientRect();
          const top = Math.max(bounds.top, 0) + 5;
          const bottom = Math.min(bounds.bottom, window.innerHeight) - 5;
          const left = Math.max(bounds.left, 0) + 5;
          const right = Math.min(bounds.right, window.innerWidth) - 5;
          const above = rect.top - top - 4;
          const below = bottom - rect.bottom - 4;
          const up = mode === "composer" || !isFilter && above > below;
          panel.style.maxHeight = Math.max(40, up ? above : below) + "px";
          panel.style.maxWidth = Math.max(80, right - left) + "px";
          panel.style.left = Math.max(left, Math.min(rect.left, right - panel.offsetWidth)) + "px";
          panel.style.top = (up ? rect.top - 4 - panel.offsetHeight : rect.bottom + 4) + "px";
        }
        position();
        const observer = new ResizeObserver(position);
        observer.observe(panel);
        observer.observe(anchor.closest(".cb-root"));
        const focus = panel.querySelector('input, [data-initial], [aria-selected="true"]') ?? panel.querySelector("button");
        focus?.focus({ preventScroll: true });
        if (page === "rename") focus?.select?.();
        const outside = (event) => {
          if (!panel.contains(event.target) && !anchor.contains(event.target)) close(false);
        };
        document.addEventListener("pointerdown", outside, true);
        document.addEventListener("focusin", outside, true);
        window.addEventListener("scroll", position, true);
        return () => {
          observer.disconnect();
          document.removeEventListener("pointerdown", outside, true);
          document.removeEventListener("focusin", outside, true);
          window.removeEventListener("scroll", position, true);
        };
      }, [page]);
      const requestId = React.useRef(null);
      async function submit() {
        if (controller.isGroupBusy()) return;
        const version = latest.current;
        try {
          let group;
          if (page === "create") {
            const title2 = name.trim();
            if (!requestId.current || requestId.current.title !== title2) requestId.current = { title: title2, id: "g-" + newRequestId() };
            group = await controller.writeGroup("createGroup", { id: requestId.current.id, name: title2 });
          } else {
            const verb = page === "delete" ? "deleteGroup" : "renameGroup";
            group = await controller.writeGroup(verb, { id: base.id, ...page === "rename" ? { name: name.trim() } : {} }, base.rev);
          }
          if (version !== latest.current) return;
          if (page === "create") requestId.current = null;
          if (page === "create" && !managed.current) {
            enter("select");
            void choose(group.id);
          } else enter("manage");
        } catch (reason) {
          if (version !== latest.current) return;
          if (reason.code === "stale_revision" && reason.data?.group && !reason.data.group.deleted) setBase(reason.data.group);
          const message = { group_name_taken: "groupNameTaken", stale_revision: "errStale", group_unavailable: "groupUnavailable" }[reason.code];
          setError(message ? tr(message) : reason.message);
          const panel = pop.current;
          if (panel && panel.ownerDocument.activeElement === panel.ownerDocument.body) {
            panel.querySelector("input, [data-initial]")?.focus();
          }
        }
      }
      const button = (text, onClick, props = {}) => h("button", { type: "button", className: "cb-btn", onClick, ...props }, text);
      function option(id) {
        const text = label(id);
        const count = isFilter ? counts.get(id)?.[s.boardStatus] ?? 0 : null;
        return button(
          h(
            React.Fragment,
            null,
            h("span", { className: "cb-group-name" }, text),
            count !== null && h("small", null, count),
            h("span", { "aria-hidden": true }, value === id ? "✓" : "")
          ),
          () => choose(id),
          { key: id ?? "ungrouped", role: "option", "aria-selected": value === id, disabled: Boolean(cardBusy), className: "cb-group-option" }
        );
      }
      function keys(event) {
        if (event.nativeEvent?.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          back();
          return;
        }
        if (event.target.getAttribute("role") !== "option") return;
        const options = [...pop.current.querySelectorAll('[role="option"]')];
        const i = options.indexOf(event.target);
        const next = { ArrowDown: (i + 1) % options.length, ArrowUp: (i + options.length - 1) % options.length, Home: 0, End: options.length - 1 }[event.key];
        if (next !== void 0) {
          event.preventDefault();
          options[next].focus();
        }
      }
      const groups = available.map((group) => group.id);
      const title = { select: heading, manage: tr("manageGroups"), create: tr("newGroup"), rename: tr("renameGroup"), delete: tr("deleteGroup") };
      let body;
      if (page === "select") {
        body = h(
          React.Fragment,
          null,
          h("div", { role: "listbox", "aria-label": heading }, [...isFilter ? [ALL_GROUPS] : [], ...groups, null].map(option)),
          h("div", { className: "cb-group-footer" }, button(tr("newGroup"), () => edit(null)), button(tr("manageGroups"), () => enter("manage")))
        );
      } else if (page === "manage") {
        body = h(
          React.Fragment,
          null,
          ...available.map((group) => button(
            label(group.id),
            () => edit(group),
            { key: group.id, className: "cb-group-option", "aria-label": tr("editGroupName").replace("{name}", () => label(group.id)) }
          )),
          h("div", { className: "cb-group-footer" }, button(tr("newGroup"), () => edit(null)), button(tr("backToGroups"), back))
        );
      } else if (page === "delete") {
        const members = counts.get(base.id) ?? { active: 0, archived: 0 };
        const impact = { name: label(base.id), ...members };
        body = h(
          React.Fragment,
          null,
          h("p", null, tr("deleteGroupImpact").replace(/\{(name|active|archived)\}/g, (_, key) => impact[key])),
          h(
            "div",
            { className: "cb-group-footer" },
            button(tr("cancel"), back, { "data-initial": "" }),
            button(tr("confirmDeleteGroup"), submit, { disabled: groupBusy })
          )
        );
      } else if (page) {
        body = h(
          React.Fragment,
          null,
          h("label", { className: "cb-group-field" }, tr("groupName"), h("input", {
            value: name,
            maxLength: MAX_GROUP_NAME,
            readOnly: groupBusy,
            onChange: (event) => setName(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter" && name.trim() && !event.nativeEvent?.isComposing) {
                event.preventDefault();
                void submit();
              }
            }
          })),
          h(
            "div",
            { className: "cb-group-footer" },
            page === "rename" && button(tr("deleteGroup"), () => enter("delete")),
            button(tr("cancel"), back),
            button(
              tr(page === "create" ? "createGroup" : "save"),
              submit,
              { className: "cb-btn cb-btn-primary", disabled: groupBusy || !name.trim() }
            )
          )
        );
      }
      return h(
        "div",
        { className: "cb-group-picker" },
        button(label(value) + (mode === "composer" ? " ▴" : " ▾"), () => {
          if (page) close();
          else {
            originalCard.current = card;
            enter("select");
          }
        }, {
          "aria-label": heading + " · " + label(value),
          "aria-haspopup": "dialog",
          "aria-expanded": Boolean(page),
          ref: trigger,
          className: "cb-btn cb-group-trigger",
          disabled: Boolean(cardBusy)
        }),
        page && h(
          "section",
          { ref: pop, popover: "manual", className: "cb-group-pop", role: "dialog", "aria-label": title[page], onKeyDown: keys },
          h("strong", null, title[page]),
          body,
          error && h("p", { role: "alert" }, error)
        )
      );
    };
  }

  // src/client/groups.css
  var groups_default = '.cb-group-picker { min-width: 0; max-width: min(100%, 17rem); }\n.cb-group-trigger { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.cb-group-pop {\n  position: fixed; inset: auto; z-index: 40; margin: 0; box-sizing: border-box;\n  width: 260px; padding: 10px; overflow: auto; overscroll-behavior: contain;\n  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;\n  color: var(--dsw-alias-label-primary); background: var(--cb-surface);\n  box-shadow: 0 6px 22px color-mix(in srgb,var(--dsw-alias-label-primary) 15%,transparent);\n  font: inherit;\n}\n.cb-group-pop strong { display: block; margin: 2px 6px 6px; }\n.cb-group-option { display: flex; align-items: center; gap: 6px; width: 100%; text-align: start;\n  min-height: 34px; padding: 4px 8px; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; overflow-wrap: anywhere; }\n.cb-group-option:hover, .cb-group-option[aria-selected="true"] { background: var(--cb-tonal); }\n.cb-group-name { flex: 1; }\n.cb-group-footer { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; padding-top: 8px; margin-top: 6px; border-top: 1px solid var(--dsw-alias-border-l1); }\n.cb-group-field { display: grid; gap: 4px; }\n.cb-group-field input { width: 100%; box-sizing: border-box; font: inherit; }\n.cb-group-pop p { margin: 8px 2px; overflow-wrap: anywhere; }\n.cb-group-pop [role="alert"] { color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary)); }\n@media (pointer: coarse) { .cb-group-option, .cb-group-footer button { min-height: 44px; } }\n';

  // src/client/board-refresh.js
  function watchBoard(load, {
    page = document,
    host = window,
    interval = 15e3,
    verifyInterval = 3e5,
    now = Date.now,
    random = Math.random
  } = {}) {
    let timer;
    let request;
    let active = true;
    const nextCheck = () => now() + verifyInterval * (0.8 + random() * 0.2);
    let verifyAt = nextCheck();
    function schedule(live) {
      clearTimeout(timer);
      if (active && page.visibilityState !== "hidden") timer = setTimeout(refresh, live ? 0 : interval);
    }
    async function refresh() {
      if (!active || request || page.visibilityState === "hidden") return;
      const current = new AbortController();
      request = current;
      let live = false;
      const force = now() >= verifyAt;
      if (force) verifyAt = nextCheck();
      try {
        live = await load({ background: true, signal: current.signal, watch: true, force });
      } finally {
        if (request === current) {
          request = null;
          schedule(live);
        }
      }
    }
    function visibilityChanged() {
      if (page.visibilityState === "hidden") {
        clearTimeout(timer);
        request?.abort();
        request = null;
      } else reconnect();
    }
    function reconnect() {
      verifyAt = 0;
      request?.abort();
      request = null;
      void refresh();
    }
    page.addEventListener("visibilitychange", visibilityChanged);
    host.addEventListener("focus", refresh);
    host.addEventListener("online", reconnect);
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
      request?.abort();
      page.removeEventListener("visibilitychange", visibilityChanged);
      host.removeEventListener("focus", refresh);
      host.removeEventListener("online", reconnect);
    };
  }

  // src/client/canvas-gesture.js
  function trackCanvasGesture(event, target, { paint, finish, cancel }) {
    const win = target.ownerDocument.defaultView;
    const pointer = event.pointerId;
    const startX = event.clientX, startY = event.clientY;
    let x = startX, y = startY, moved = false, frame = 0, closed = false;
    function update(e) {
      x = e.clientX;
      y = e.clientY;
      if (Math.hypot(x - startX, y - startY) >= 5) moved = true;
    }
    function move(e) {
      if (e.pointerId !== pointer) return;
      update(e);
      if (moved && paint && !frame) frame = win.requestAnimationFrame(() => {
        frame = 0;
        paint(x - startX, y - startY);
      });
    }
    function cleanup() {
      closed = true;
      if (frame) win.cancelAnimationFrame(frame);
      target.removeEventListener("lostpointercapture", interrupted);
      target.removeEventListener("touchstart", claimTouch, true);
      win.removeEventListener("pointermove", move);
      win.removeEventListener("pointerup", up);
      win.removeEventListener("pointercancel", interrupted);
      win.removeEventListener("keydown", escape, true);
      win.removeEventListener("blur", stop);
      if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
    }
    function stop() {
      if (closed) return;
      cleanup();
      cancel();
    }
    function up(e) {
      if (e.pointerId !== pointer) return;
      update(e);
      cleanup();
      finish(x - startX, y - startY, moved);
    }
    function interrupted(e) {
      if (e.pointerId === pointer) stop();
    }
    function escape(e) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      stop();
    }
    function claimTouch(e) {
      if (e.touches.length === 1 && e.cancelable) e.preventDefault();
    }
    if (event.pointerType === "touch") target.addEventListener("touchstart", claimTouch, { capture: true, passive: false, once: true });
    target.setPointerCapture(pointer);
    target.addEventListener("lostpointercapture", interrupted);
    win.addEventListener("pointermove", move, { passive: true });
    win.addEventListener("pointerup", up);
    win.addEventListener("pointercancel", interrupted);
    win.addEventListener("keydown", escape, true);
    win.addEventListener("blur", stop);
    return { target, cancel: stop };
  }
  function createLinkPreview(pathRef, hits) {
    let origin, target, pointer, frame;
    function highlight(port) {
      if (target === port) return;
      target?.removeAttribute("data-link-target");
      target = port;
      target?.setAttribute("data-link-target", "");
    }
    function paint() {
      frame = void 0;
      const path = pathRef.current;
      if (!origin?.isConnected || !path || !pointer) return;
      const svg = path.ownerSVGElement.getBoundingClientRect();
      const box = origin.getBoundingClientRect();
      const x = box.x + box.width / 2 - svg.x, y = box.y + box.height / 2 - svg.y;
      path.setAttribute("d", `M ${x} ${y} L ${pointer.x - svg.x} ${pointer.y - svg.y}`);
      const ports = hits.at(pointer.x, pointer.y, pointer.type, origin.dataset.port ?? origin.dataset.linkSource);
      highlight(ports.length === 1 ? ports[0] : null);
    }
    function repaint(anchor = origin) {
      origin = anchor;
      if (origin && pointer && frame === void 0) frame = requestAnimationFrame(paint);
    }
    function point(port, x, y, type) {
      origin = port;
      pointer = { x, y, type };
      repaint();
    }
    function clear() {
      if (frame !== void 0) cancelAnimationFrame(frame);
      frame = void 0;
      origin = pointer = null;
      highlight(null);
      pathRef.current?.removeAttribute("d");
    }
    return { point, clear, repaint };
  }

  // src/client/canvas-port-hit.js
  function createPortHitTest(surface) {
    let buckets;
    const band = 64;
    function measure(stage, bounds) {
      buckets = /* @__PURE__ */ new Map();
      for (const port of stage.querySelectorAll("[data-port]")) {
        const box = port.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        const x = box.x + box.width / 2 - bounds.x, y = box.y + box.height / 2 - bounds.y;
        const item = { port, x, y, w: box.width, h: box.height };
        const radius = Math.max(44, box.height) / 2;
        for (let k = Math.floor((y - radius) / band); k <= Math.floor((y + radius) / band); k++) {
          if (!buckets.has(k)) buckets.set(k, []);
          buckets.get(k).push(item);
        }
      }
    }
    function at(clientX, clientY, pointerType, source) {
      const stage = surface.current;
      if (!stage) return [];
      const doc = stage.ownerDocument;
      const face = doc.elementFromPoint(clientX, clientY);
      if (!stage.contains(face) || face.closest(".cb-canvas-proxies, .cb-canvas-prompt, dialog, nav")) return [];
      if (face.closest("button, input, a, select") && !face.closest("[data-port]")) return [];
      const bounds = stage.getBoundingClientRect();
      if (!buckets) measure(stage, bounds);
      const x = clientX - bounds.x, y = clientY - bounds.y;
      const minimum = pointerType === "touch" || doc.defaultView.matchMedia("(pointer: coarse)").matches ? 44 : 24;
      const slot = face.closest("[data-canvas-id]");
      const matches = [];
      for (const item of buckets.get(Math.floor(y / band)) || []) {
        const p = item.port;
        if (p.dataset.port === source || p.getAttribute("aria-disabled") === "true" || Math.abs(x - item.x) > Math.max(minimum, item.w) / 2 || Math.abs(y - item.y) > Math.max(minimum, item.h) / 2 || slot && !slot.contains(p)) continue;
        const cx = Math.max(bounds.left + 1, Math.min(bounds.right - 1, bounds.left + item.x));
        const cy = Math.max(bounds.top + 1, Math.min(bounds.bottom - 1, bounds.top + item.y));
        if (doc.elementFromPoint(cx, cy)?.closest("[data-port]") === p) matches.push(p);
      }
      return matches;
    }
    return { at, invalidate() {
      buckets = void 0;
    } };
  }

  // src/client/canvas-camera.js
  function viewportPoint(viewport, event) {
    const bounds = viewport.getBoundingClientRect();
    return { x: event.clientX - bounds.left - viewport.clientLeft, y: event.clientY - bounds.top - viewport.clientTop };
  }
  function worldPoint(camera, point) {
    return { x: (point.x - camera.x) / camera.scale, y: (point.y - camera.y) / camera.scale };
  }
  function rootRenderBounds(camera, width, height) {
    const padding = 96, tile = 128;
    const step = camera.scale * tile;
    return {
      left: Math.floor((-camera.x - padding) / step) * tile,
      top: Math.floor((-camera.y - padding) / step) * tile,
      right: Math.ceil((width - camera.x + padding) / step) * tile,
      bottom: Math.ceil((height - camera.y + padding) / step) * tile
    };
  }
  function rootsInBounds(cards, places, bounds, pinned) {
    const mounted = cards.filter((card) => {
      if (pinned.has(card.id)) return true;
      const p = places.get(card.id);
      return p.x < bounds.right && p.x + p.width > bounds.left && p.y < bounds.bottom && p.y + p.height > bounds.top;
    });
    return mounted.length >= cards.length * 0.8 ? cards : mounted;
  }
  function zoomAt(camera, point, factor, minScale) {
    const scale = Math.max(Math.min(camera.scale, minScale), Math.min(3, camera.scale * factor));
    if (scale === camera.scale) return camera;
    const world = worldPoint(camera, point);
    return { x: point.x - world.x * scale, y: point.y - world.y * scale, scale };
  }
  function paintCamera(world, label, camera) {
    world.style.transform = "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.scale + ")";
    if (label) label.textContent = Math.round(camera.scale * 100) + "%";
  }
  function ownsScroll(target, viewport) {
    if (target.closest('input, textarea, select, [contenteditable="true"], [data-native-wheel]')) return true;
    for (let el = target; el && el !== viewport; el = el.parentElement) {
      if (!(el.scrollHeight > el.clientHeight + 1)) continue;
      if (["scroll", "auto"].includes(getComputedStyle(el).overflowY)) return true;
    }
    return false;
  }
  function watchCanvasWheel(viewport, zoom, busy, save) {
    const win = viewport.ownerDocument.defaultView;
    let timer;
    function flush() {
      if (timer === void 0) return;
      win.clearTimeout(timer);
      timer = void 0;
      save();
    }
    function wheel(event) {
      const mode = event.deltaMode, dy = event.deltaY;
      if (!event.cancelable || event.defaultPrevented || !Number.isFinite(dy) || !dy || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(dy) || ownsScroll(event.target, viewport)) return;
      event.preventDefault();
      if (busy()) return;
      const unit = mode === 1 ? 16 : mode === 2 ? viewport.clientHeight : 1;
      const pixels = Math.max(-240, Math.min(240, dy * unit));
      zoom(Math.exp(-pixels * 2e-3), viewportPoint(viewport, event));
      if (save) {
        win.clearTimeout(timer);
        timer = win.setTimeout(flush, 140);
      }
    }
    viewport.addEventListener("wheel", wheel, { passive: false });
    if (save) win.addEventListener("pagehide", flush);
    return () => {
      viewport.removeEventListener("wheel", wheel);
      if (save) win.removeEventListener("pagehide", flush);
      flush();
    };
  }

  // src/client/network-model.js
  var endpointKey = ({ cardId, nodeId }) => cardId + "/" + nodeId;
  function markSameNames(siblings, labels2) {
    if (siblings.length < 2) return;
    const byTitle = /* @__PURE__ */ new Map();
    for (const node of siblings) {
      if (!byTitle.has(node.title)) byTitle.set(node.title, []);
      byTitle.get(node.title).push(node);
    }
    for (const [title, peers] of byTitle) {
      if (peers.length < 2) continue;
      const longest = peers.reduce((max, peer) => Math.max(max, peer.id.length), 0);
      let width = 4;
      while (width < longest && new Set(peers.map((peer) => peer.id.slice(-width))).size < peers.length) width++;
      for (const peer of peers) {
        let label = "[#" + peer.id.slice(-width) + "] " + title;
        while (byTitle.has(label)) label = "#" + label;
        labels2.set(peer, label);
      }
    }
  }
  function buildNetwork(cards, edges, folded, getTree) {
    const nodes = /* @__PURE__ */ new Map();
    const cardsInOrder = cards.filter((card) => card.status === "active").sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || "") || a.id.localeCompare(b.id));
    const labels2 = /* @__PURE__ */ new Map();
    markSameNames(cardsInOrder, labels2);
    const boxes = cardsInOrder.map((card) => {
      const { root } = getTree(card);
      const rows = [];
      const stack = [{ node: root, parent: null, visibleAncestor: null, foldedInto: null }];
      while (stack.length) {
        const { node, parent, visibleAncestor, foldedInto } = stack.pop();
        const pending = pendingThreadAction(node.thread);
        const archived = isArchivedNode(node);
        const endpoint2 = { cardId: card.id, nodeId: node.id };
        const key = endpointKey(endpoint2);
        const title = labels2.get(node === root ? card : node) ?? node.title;
        const row = {
          key,
          endpoint: endpoint2,
          node,
          parent,
          visibleAncestor,
          title,
          depth: node.depth,
          archived,
          writable: card.status === "active" && !card.pendingAction && !archived && !pending,
          representative: foldedInto || key,
          hasChildren: false
        };
        const included = node === root || !archived;
        if (included) {
          nodes.set(key, row);
          if (visibleAncestor) visibleAncestor.hasChildren = true;
          if (!foldedInto) rows.push(row);
        }
        const nextFold = foldedInto ?? (included && folded.has(key) ? key : null);
        markSameNames(node.children, labels2);
        for (let i = node.children.length - 1; i >= 0; i--) {
          stack.push({ node: node.children[i], parent: row, visibleAncestor: included ? row : visibleAncestor, foldedInto: nextFold });
        }
      }
      return { card, rows };
    });
    const links = [];
    for (const edge of edges || []) {
      if (edge.deleted) continue;
      const a = nodes.get(endpointKey(edge.a)), b = nodes.get(endpointKey(edge.b));
      if (!a || !b || a.archived || b.archived) continue;
      const left = nodes.get(a.representative), right = nodes.get(b.representative);
      const directed = edge.directed === true;
      links.push({ edge, a, b, start: left, end: right, directed });
    }
    return { nodes, boxes, links };
  }
  function nodePath2(row) {
    const path = [];
    for (let ancestor = row; ancestor; ancestor = ancestor.parent) path.push(ancestor.title);
    return path.reverse().join(" › ");
  }

  // src/client/network-routing.js
  var distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  var same = (a, b) => a.x === b.x && a.y === b.y;
  function blocked(a, b, boxes) {
    const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
    const top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y);
    return boxes.some((box) => right > box.x && left < box.x + box.width && bottom > box.y && top < box.y + box.height);
  }
  function clearance(port, boxes) {
    let room = Infinity;
    for (const box of boxes) {
      if (port.y <= box.y || port.y >= box.y + box.height) continue;
      const near = port.side === 1 ? box.x - port.x : port.x - (box.x + box.width);
      if (near >= 0) room = Math.min(room, near);
      else if (port.x > box.x && port.x < box.x + box.width) return 0;
    }
    return room;
  }
  var offset = (port, length) => ({ x: port.x + port.side * length, y: port.y });
  function corridorPath(start, end, boxes, bounds) {
    const { west, east, north, south } = bounds;
    const events = /* @__PURE__ */ new Map([[north, []], [south, []], [start.y, []], [end.y, []]]);
    function event(y, box, enters) {
      if (!events.has(y)) events.set(y, []);
      events.get(y).push({ box, enters });
    }
    for (const box of boxes) {
      if (box.x >= east || box.x + box.width <= west || box.y >= south || box.y + box.height <= north) continue;
      event(Math.max(box.y, north), box, true);
      event(Math.min(box.y + box.height, south), box, false);
    }
    const ys = [...events.keys()].sort((a, b) => a - b);
    const active = /* @__PURE__ */ new Set(), seeds = [], targets = /* @__PURE__ */ new Set();
    let previous = [];
    for (let i = 0; i < ys.length - 1; i++) {
      let interval = function(left2, right) {
        if (right <= left2) return;
        const cell = { left: left2, right, y, neighbors: [] };
        strip.push(cell);
        if (low <= start.y && high >= start.y && left2 <= start.x && start.x <= right) seeds.push(cell);
        if (low <= end.y && high >= end.y && left2 <= end.x && end.x <= right) targets.add(cell);
      };
      const low = ys[i], high = ys[i + 1], y = (low + high) / 2;
      for (const { box, enters } of events.get(low)) {
        if (enters) active.add(box);
        else active.delete(box);
      }
      const strip = [];
      let left = west;
      for (const box of [...active].sort((a2, b2) => a2.x - b2.x)) {
        interval(left, Math.min(east, box.x));
        left = Math.max(left, box.x + box.width);
      }
      interval(left, east);
      let a = 0, b = 0;
      while (a < previous.length && b < strip.length) {
        const above = previous[a], below = strip[b];
        if (Math.min(above.right, below.right) > Math.max(above.left, below.left)) {
          above.neighbors.push(below);
          below.neighbors.push(above);
        }
        if (above.right <= below.right) a++;
        if (below.right <= above.right) b++;
      }
      previous = strip;
    }
    const queue = [...seeds], seen = new Map(seeds.map((cell) => [cell, null]));
    for (let i = 0; i < queue.length; i++) {
      const cell = queue[i];
      if (targets.has(cell)) {
        const route = [];
        for (let step = cell; step; step = seen.get(step)) route.push(step);
        route.reverse();
        const points = [start];
        let x = start.x;
        for (let j = 1; j < route.length; j++) {
          const from = route[j - 1], to = route[j];
          const left = Math.max(from.left, to.left), right = Math.min(from.right, to.right);
          const pad = Math.min(9, (right - left) / 2);
          const nextX = Math.max(left + pad, Math.min(right - pad, x));
          if (x !== nextX) points.push({ x, y: from.y }, { x: nextX, y: from.y });
          x = nextX;
        }
        points.push({ x, y: cell.y }, { x: end.x, y: cell.y }, end);
        return points;
      }
      for (const next of cell.neighbors) {
        if (seen.has(next)) continue;
        seen.set(next, cell);
        queue.push(next);
      }
    }
    return null;
  }
  function detour(start, end, boxes) {
    const bounds = {
      west: Math.max(2, Math.min(start.x, end.x) - 56),
      east: Math.max(start.x, end.x) + 56,
      north: Math.max(2, Math.min(start.y, end.y) - 56),
      south: Math.max(start.y, end.y) + 56
    };
    const nearby = corridorPath(start, end, boxes, bounds);
    if (nearby) return nearby;
    for (const box of boxes) {
      bounds.west = Math.min(bounds.west, Math.max(2, box.x - 16));
      bounds.east = Math.max(bounds.east, box.x + box.width + 16);
      bounds.north = Math.min(bounds.north, Math.max(2, box.y - 16));
      bounds.south = Math.max(bounds.south, box.y + box.height + 16);
    }
    return corridorPath(start, end, boxes, bounds);
  }
  function roundedPath(points, boxes) {
    const turns = [];
    for (const point of points) {
      let last2 = turns.at(-1);
      if (last2 && same(last2, point)) continue;
      const prev = turns.at(-2);
      if (prev && (prev.x === last2.x && last2.x === point.x || prev.y === last2.y && last2.y === point.y)) turns.pop();
      turns.push(point);
    }
    let d = "M " + turns[0].x + " " + turns[0].y;
    for (let i = 1; i < turns.length - 1; i++) {
      const a = turns[i - 1], b = turns[i], c = turns[i + 1];
      const r = Math.min(10, distance(a, b) / 2, distance(b, c) / 2);
      const before = { x: b.x + Math.sign(a.x - b.x) * r, y: b.y + Math.sign(a.y - b.y) * r };
      const after = { x: b.x + Math.sign(c.x - b.x) * r, y: b.y + Math.sign(c.y - b.y) * r };
      if (blocked(before, after, boxes)) d += " L " + b.x + " " + b.y;
      else d += " L " + before.x + " " + before.y + " Q " + b.x + " " + b.y + " " + after.x + " " + after.y;
    }
    const last = turns.at(-1);
    return d + " L " + last.x + " " + last.y;
  }
  function wireRoute(p, q, layout2, ordinal, arrowStart = false, arrowEnd = true) {
    if (same(p, q)) return null;
    const boxes = [...layout2.boxes.values()];
    const roomA = clearance(p, boxes), roomB = clearance(q, boxes);
    if (!roomA || !roomB) return null;
    const a = offset(p, Math.min(arrowStart ? 8 : 0, roomA / 4));
    const b = offset(q, Math.min(arrowEnd ? 8 : 0, roomB / 4));
    if (p.side !== q.side && (b.x - a.x) * p.side > 0 && !blocked(a, b, boxes)) {
      const arm = Math.abs(b.x - a.x) * 0.5;
      return { bounds: pathBounds([p, q]), d: "M " + a.x + " " + a.y + " C " + (a.x + p.side * arm) + " " + a.y + " " + (b.x + q.side * arm) + " " + b.y + " " + b.x + " " + b.y };
    }
    const gap2 = layout2.narrow ? 34 + ordinal % 5 : 24 + ordinal % 5 * 3;
    const start = offset(p, Math.min(gap2, roomA / 2)), end = offset(q, Math.min(gap2, roomB / 2));
    let best = null, bestLength = Infinity;
    function consider(midpoints) {
      const points = [start, ...midpoints, end];
      let length = 0;
      for (let i = 1; i < points.length; i++) {
        if (blocked(points[i - 1], points[i], boxes)) return;
        length += distance(points[i - 1], points[i]);
      }
      if (length < bestLength) {
        best = points;
        bestLength = length;
      }
    }
    const west = boxes.reduce((min, box) => Math.min(min, box.x), Infinity) - gap2;
    const east = boxes.reduce((max, box) => Math.max(max, box.x + box.width), 0) + gap2;
    const rails = layout2.narrow ? [west] : [start.x, end.x, (start.x + end.x) / 2, west, east];
    for (const x of rails) consider([{ x, y: start.y }, { x, y: end.y }]);
    best ||= detour(start, end, boxes);
    return best && { bounds: pathBounds([p, ...best, q]), d: roundedPath([a, ...best, b], boxes) };
  }
  function pathBounds(points) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const p of points) {
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
      top = Math.min(top, p.y);
      bottom = Math.max(bottom, p.y);
    }
    return { left, right, top, bottom };
  }

  // src/client/canvas-frames.js
  var frameWidth = 244;
  var noteHeight = 166;
  var rowHeight = 44;
  var indent = 8;
  function buildCanvasFrames(cards, edges, getTree, overrides, branch) {
    const folded = /* @__PURE__ */ new Set();
    for (const card of cards) {
      if (card.status !== "active") continue;
      const { nodes } = getTree(card);
      const origin = branch?.cardId === card.id ? nodes.get(branch.nodeId) : null;
      for (const node of nodes.values()) {
        if (!node.children.length) continue;
        const key = endpointKey({ cardId: card.id, nodeId: node.id });
        if (overrides.get(key) ?? (!origin || node.depth > origin.depth)) folded.add(key);
      }
      for (let node = origin?.parent; node; node = node.parent) folded.delete(endpointKey({ cardId: card.id, nodeId: node.id }));
    }
    const graph = buildNetwork(cards, edges, folded, getTree);
    const frames = /* @__PURE__ */ new Map(), byKey = /* @__PURE__ */ new Map();
    for (const { card, rows } of graph.boxes) {
      for (const row of rows) {
        const parent = byKey.get(row.visibleAncestor?.key);
        const isOrigin = branch?.cardId === card.id && branch.nodeId === row.endpoint.nodeId;
        if (branch && !parent && !isOrigin) continue;
        const boardRoot = !branch && !parent;
        const depth = parent ? parent.depth + 1 : 0;
        const frame = {
          row,
          depth,
          children: [],
          top: 0,
          inset: 0,
          absTop: 0,
          absInset: 0,
          head: boardRoot ? noteHeight : rowHeight,
          boardRoot
        };
        if (parent) parent.children.push(frame);
        else frames.set(card.id, frame);
        byKey.set(row.key, frame);
      }
    }
    const ordered = [...byKey.values()];
    for (let i = ordered.length - 1; i >= 0; --i) {
      const frame = ordered[i];
      let height = frame.head;
      for (const child of frame.children) {
        child.top = height;
        child.inset = child.depth <= 3 ? indent : 0;
        height += child.height;
      }
      frame.height = height;
    }
    for (const frame of ordered) {
      for (const child of frame.children) {
        child.absTop = frame.absTop + child.top;
        child.absInset = frame.absInset + child.inset;
      }
    }
    return { graph, frames, byKey, folded };
  }
  function canvasConnections(model, visibleIds, selectedKey = null, showAll = true) {
    const wires = /* @__PURE__ */ new Map(), hidden = /* @__PURE__ */ new Map();
    const displayed = (row) => visibleIds.has(row.endpoint.cardId) && model.byKey.has(row.key);
    const relevant = (link) => showAll || [link.a, link.b, link.start, link.end].some((row) => row.key === selectedKey);
    for (const link of model.graph.links) {
      if (!relevant(link)) continue;
      const recorded = /* @__PURE__ */ new Set();
      for (const [actual, shown, other] of [[link.a, link.start, link.end], [link.b, link.end, link.start]]) {
        if (!displayed(shown) || recorded.has(shown.key) || actual === shown && displayed(other)) continue;
        if (!hidden.has(shown.key)) hidden.set(shown.key, []);
        hidden.get(shown.key).push(link);
        recorded.add(shown.key);
      }
      const { start, end } = link;
      if (start === end || !displayed(start) || !displayed(end)) continue;
      const key = start.key < end.key ? start.key + "|" + end.key : end.key + "|" + start.key;
      if (!wires.has(key)) wires.set(key, { key, start, end, arrowStart: false, arrowEnd: false, proxy: false, links: [] });
      const wire = wires.get(key);
      wire.links.push(link);
      if (link.directed) wire[end === wire.end ? "arrowEnd" : "arrowStart"] = true;
      if (start !== link.a || end !== link.b) wire.proxy = true;
    }
    return { wires: [...wires.values()], hidden };
  }
  function canvasWirePath(wire, frames, places, index) {
    const a = places.get(wire.start.endpoint.cardId), b = places.get(wire.end.endpoint.cardId);
    function anchor(row, place) {
      const frame = frames.get(row.key);
      return {
        x: place.x + place.width - frame.absInset,
        y: place.y + frame.absTop + frame.head / 2
      };
    }
    const start = anchor(wire.start, a), end = anchor(wire.end, b);
    const p = { x: a.x + a.width, y: start.y, side: 1 };
    const q = { x: b.x + b.width, y: end.y, side: 1 };
    const route = wireRoute(p, q, { boxes: places }, index, false, false);
    if (route) {
      const path = start.x === p.x ? route.d : `M ${start.x} ${start.y} L ${route.d.slice(2)}`;
      return end.x === q.x ? path : `${path} L ${end.x} ${end.y}`;
    }
    const arm = Math.max(30, Math.abs(end.x - start.x) / 2);
    return `M ${start.x} ${start.y} C ${start.x + arm} ${start.y}, ${end.x + arm} ${end.y}, ${end.x} ${end.y}`;
  }

  // src/client/views/canvas-frames.js
  function createFrameViews({ React, tr }) {
    const h = React.createElement;
    const Icon = createBoardIcon(React);
    const button = (label, text, props) => h("button", { type: "button", title: label, "aria-label": label, ...props }, text);
    function ArrowMarker({ id }) {
      return h(
        "marker",
        {
          id,
          viewBox: "0 0 14 12",
          refX: 14,
          refY: 6,
          markerWidth: 14,
          markerHeight: 12,
          markerUnits: "userSpaceOnUse",
          orient: "auto-start-reverse"
        },
        h("polygon", { points: "0,0 14,6 0,12", fill: "var(--cb-accent)" })
      );
    }
    function Frame({ frame, model, connections, controls, renderNote }) {
      const { row, children, boardRoot } = frame;
      const { key, endpoint: endpoint2 } = row;
      const expanded = !model.folded.has(key);
      const selected = controls.selected === key;
      const hiddenLinks = connections.hidden.get(key);
      const editing = controls.editing;
      const select = {
        "aria-label": tr("canvasSelectNode").replace("{title}", () => row.title),
        "aria-pressed": selected,
        "data-canvas-select": key,
        onClick: () => controls.select(row)
      };
      const open = selected && button(tr("netOpen") + " · " + row.title, h(Icon, { name: "open", size: 16 }), {
        className: "cb-frame-open",
        "data-canvas-open": key,
        onClick: () => controls.open(endpoint2)
      });
      const fold = row.hasChildren && button(
        tr(expanded ? "treeCollapse" : "treeExpand").replace("{title}", () => row.title),
        h(
          React.Fragment,
          null,
          h(Icon, { name: expanded ? "chevronDown" : "chevronRight", size: 15 }),
          boardRoot && tr("treeNodes")
        ),
        {
          className: "cb-frame-fold",
          "aria-expanded": expanded,
          "data-canvas-fold": key,
          onClick: () => controls.fold(row)
        }
      );
      const proxy = hiddenLinks && button(tr("canvasHiddenLinks").replace("{n}", String(hiddenLinks.length)), "↗ " + hiddenLinks.length, {
        className: "cb-frame-proxy",
        "data-canvas-proxy": key,
        "aria-haspopup": "dialog",
        onClick: (e) => controls.proxy(hiddenLinks, e.currentTarget)
      });
      return h(
        "div",
        {
          className: "cb-frame" + (boardRoot ? " cb-frame-card" : ""),
          "data-canvas-node": key,
          "data-selected": selected || void 0,
          style: { height: frame.height, top: frame.top, insetInline: frame.inset }
        },
        boardRoot ? h("div", { className: "cb-frame-note", style: { height: frame.head } }, renderNote({
          titleButton: select,
          headerAction: open,
          footerAction: h(React.Fragment, null, fold, proxy)
        })) : h(
          "div",
          { className: "cb-frame-head" },
          fold,
          h("button", { type: "button", className: "cb-frame-title", title: row.title, ...select }, row.title),
          proxy,
          open
        ),
        button(
          tr(editing.source && editing.directed ? "netEndPort" : editing.directed ? "netStartPort" : "netChooseEndpoint") + " · " + row.title,
          "",
          {
            className: "cb-frame-port",
            style: { top: (frame.head - 44) / 2 },
            "data-port": key,
            "aria-pressed": editing.source === key,
            "aria-disabled": editing.unavailable(row) || void 0,
            onClick: () => editing.start(row)
          }
        ),
        children.map((child) => h(Frame, { key: child.row.key, frame: child, model, connections, controls }))
      );
    }
    function WireLayer({ wires, model, places, dragPaint, choose, selected }) {
      const marker = "cb-frame-arrow-" + React.useId();
      const svg = React.useRef(null), hitLayer = React.useRef(null);
      const paths2 = React.useMemo(() => wires.map((wire, index) => ({
        wire,
        d: canvasWirePath(wire, model.byKey, places, index),
        title: wire.links.map((link) => nodePath2(link.a) + (link.directed ? " → " : " — ") + nodePath2(link.b)).join("\n")
      })), [wires, model, places]);
      React.useLayoutEffect(() => {
        const byCard = /* @__PURE__ */ new Map();
        const elements = svg.current.querySelectorAll("[data-canvas-wire]");
        const hits = hitLayer.current.querySelectorAll("[data-wire]");
        paths2.forEach(({ wire, d }, index) => {
          const entry = { element: elements[index], hit: hits[index], wire, d, index };
          for (const id of /* @__PURE__ */ new Set([wire.start.endpoint.cardId, wire.end.endpoint.cardId])) {
            if (!byCard.has(id)) byCard.set(id, []);
            byCard.get(id).push(entry);
          }
        });
        dragPaint.current = (id, preview) => {
          const connected = byCard.get(id);
          if (!connected) return;
          const next = preview && new Map(places).set(id, { ...places.get(id), ...preview });
          for (const { element, hit, wire, d, index } of connected) {
            const path = next ? canvasWirePath(wire, model.byKey, next, index) : d;
            element.setAttribute("d", path);
            hit.setAttribute("d", path);
          }
        };
        return () => {
          dragPaint.current = null;
        };
      }, [paths2]);
      return h(
        React.Fragment,
        null,
        h(
          "svg",
          { className: "cb-frame-wires cb-frame-hits", ref: hitLayer, "aria-hidden": true },
          paths2.map(({ wire, d, title }) => h("path", {
            key: wire.key,
            d,
            className: "cb-frame-wire-hit",
            "data-wire": wire.key,
            onClick: () => choose(wire.links)
          }, h("title", null, title)))
        ),
        h(
          "svg",
          { className: "cb-frame-wires", ref: svg, "aria-hidden": true },
          h("defs", null, h(ArrowMarker, { id: marker })),
          paths2.map(({ wire, d, title }) => h("path", {
            key: wire.key,
            d,
            "data-canvas-wire": wire.key,
            "data-emphasis": wire.links.some((link) => [link.a, link.b, link.start, link.end].some((row) => row.key === selected)) || void 0,
            "data-from": wire.start.key,
            "data-to": wire.end.key,
            "data-link-count": wire.links.length,
            "data-proxy": wire.proxy || void 0,
            markerStart: wire.arrowStart ? "url(#" + marker + ")" : void 0,
            markerEnd: wire.arrowEnd ? "url(#" + marker + ")" : void 0
          }, h("title", null, title)))
        )
      );
    }
    return { Frame, WireLayer, ArrowMarker };
  }

  // src/client/views/canvas-relations.js
  function createCanvasRelations({ React, tr, controller }) {
    const h = React.createElement;
    const button = (text, click, props) => h("button", { type: "button", className: "cb-btn", onClick: click, ...props }, text);
    function useRelations(graph, edges, visibleIds) {
      const supports = controller.useStore((s) => s.supportsEdgeTypes);
      controller.useStore((s) => s.operations);
      controller.useStore((s) => s.archiveOperations);
      controller.useStore((s) => s.deletions);
      const [picked, select] = React.useState(null);
      const [all, setAll] = React.useState(true);
      const [directed, setDirected] = React.useState(true);
      const [source, setSource] = React.useState(null);
      const [choices, setChoices] = React.useState(null);
      const [list, setList] = React.useState(null);
      const [notice, setNotice] = React.useState("");
      const [undo, setUndo] = React.useState(null);
      const live = React.useRef(false);
      React.useEffect(() => {
        live.current = true;
        return () => {
          live.current = false;
        };
      }, []);
      const unavailable = (row) => !supports || !row?.writable || !controller.mayWriteCard(row.endpoint.cardId, "addEdge");
      const pending = graph?.nodes.get(source);
      const undoA = undo && graph?.nodes.get(endpointKey(undo.a)), undoB = undo && graph?.nodes.get(endpointKey(undo.b));
      const canUndo = undo && !unavailable(undoA) && !unavailable(undoB) && edges.some((edge) => edge.id === undo.id && edge.deleted && edge.rev === undo.rev) && !graph.links.some((link) => link.directed !== (undo.directed === true) && (link.a === undoA && link.b === undoB || link.a === undoB && link.b === undoA));
      const undoNotice = canUndo && tr("netRemoved") + " · " + undoA.title + (undo.directed ? " → " : " — ") + undoB.title;
      const blocked2 = Boolean(source && (!supports || !pending?.writable));
      React.useEffect(() => {
        if (blocked2) {
          setSource(null);
          setChoices(null);
          setNotice(tr("networkWriteBlocked"));
        }
      }, [blocked2]);
      async function write(verb, a, b, revision, type) {
        setSource(null);
        if (unavailable(a) || unavailable(b)) {
          setNotice(tr("networkWriteBlocked"));
          return;
        }
        try {
          const receipt = await controller.changeEdge(verb, a.endpoint, b.endpoint, revision, type);
          if (!live.current || !receipt) return;
          const removed = verb === "removeEdge";
          const result = tr(removed ? receipt.changed ? "netRemoved" : "netAlreadyRemoved" : receipt.changed ? "netAdded" : "netExists");
          const message = result + " · " + a.title + (type ? " → " : " — ") + b.title;
          setNotice("");
          if (!removed || !receipt.changed) controller.showToast(message);
          if (receipt.changed) setUndo(removed ? receipt.edge : null);
        } catch (error) {
          if (live.current) setNotice(error?.message || tr("errGeneric"));
        }
      }
      function connect(from, to) {
        const a = graph?.nodes.get(from), b = graph?.nodes.get(to);
        setSource(null);
        select(from);
        if (unavailable(a) || unavailable(b) || !visibleIds.has(b.endpoint.cardId)) {
          setNotice(tr("networkWriteBlocked"));
          return;
        }
        if (a === b) {
          setNotice("");
          return;
        }
        void write("addEdge", a, b, void 0, directed);
      }
      function start(row) {
        if (source) {
          connect(source, row.key);
          return;
        }
        if (unavailable(row)) {
          setNotice(tr("networkWriteBlocked"));
          return;
        }
        select(row.key);
        setSource(row.key);
        setNotice("");
        setList(null);
      }
      function finishPorts(from, ports) {
        const keys = ports.map((p) => p.dataset.port);
        if (keys.length > 1) {
          setChoices({ from, keys });
          return;
        }
        if (keys.length === 1) {
          choosePort(from, keys[0]);
          return;
        }
        setSource(null);
        setNotice(tr("netMissedPort"));
      }
      function choosePort(from, key) {
        setChoices(null);
        const row = graph?.nodes.get(key);
        if (unavailable(row) || !visibleIds.has(row.endpoint.cardId)) {
          setSource(null);
          setNotice(tr("networkWriteBlocked"));
          return;
        }
        if (from) connect(from, key);
        else start(row);
      }
      function pick(key) {
        select(key);
        setSource(null);
        setNotice("");
      }
      function show(links) {
        setSource(null);
        setNotice("");
        setList(links ? links.map((link) => link.edge.id) : "all");
      }
      function restore(view) {
        setAll(view.all !== false);
        setDirected(view.directed !== false);
        setList(view.list ?? null);
        setSource(null);
        setNotice("");
      }
      return {
        picked,
        pick,
        select,
        all,
        setAll,
        directed,
        setDirected,
        source,
        pending,
        start,
        connect,
        supports,
        unavailable,
        choices,
        choosePort,
        finishPorts,
        cancel: () => {
          setSource(null);
          setChoices(null);
          setNotice("");
        },
        list,
        show,
        close: () => setList(null),
        notice: notice || undoNotice,
        canUndo,
        remove: (link) => write("removeEdge", link.a, link.b, link.edge.rev, link.directed),
        undo: () => write("addEdge", undoA, undoB, undo.rev, undo.directed === true),
        restore
      };
    }
    function RelationList({ graph, editing, locate, dismiss }) {
      const ref = React.useRef(null);
      React.useLayoutEffect(() => {
        ref.current.querySelector("button")?.focus({ preventScroll: true });
      }, []);
      const ids = editing.list === "all" ? null : new Set(editing.list);
      const links = ids ? graph.links.filter((link) => ids.has(link.edge.id)) : graph.links;
      return h(
        "section",
        {
          className: "cb-canvas-proxies",
          ref,
          role: "dialog",
          "aria-label": tr("netLinks"),
          "data-native-wheel": "",
          onKeyDown(e) {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              dismiss();
            }
          }
        },
        h(
          "header",
          null,
          h("strong", null, tr("netLinks") + " · " + links.length),
          button("×", dismiss, { className: "cb-icon-btn", "aria-label": tr("close") })
        ),
        !links.length && h("p", null, tr("netEmpty")),
        links.map((link) => {
          const { edge, a, b, directed } = link;
          const from = nodePath2(a), to = nodePath2(b);
          const description = from + (directed ? " → " : " — ") + to;
          return h(
            "div",
            { key: edge.id, className: "cb-canvas-pair", "data-edge": edge.id, role: "group", "aria-label": description },
            button(from, () => locate(a), { "data-canvas-locate": a.key }),
            h("span", { "aria-hidden": true }, directed ? "→" : "—"),
            button(to, () => locate(b), { "data-canvas-locate": b.key }),
            button(tr("netRemove"), () => editing.remove(link), {
              "data-canvas-remove": edge.id,
              "aria-label": tr("netRemove") + " · " + description,
              disabled: editing.unavailable(a) || editing.unavailable(b)
            })
          );
        })
      );
    }
    function PortChoices({ graph, editing }) {
      const dialog = React.useRef(null);
      React.useLayoutEffect(() => {
        const el = dialog.current;
        el.showModal();
        return () => el.close();
      }, []);
      return h(
        "dialog",
        {
          ref: dialog,
          className: "cb-port-choices",
          "aria-label": tr("netChoosePort"),
          onCancel: (e) => {
            e.preventDefault();
            editing.cancel();
          }
        },
        h("strong", null, tr("netChoosePort")),
        editing.choices.keys.map((key) => {
          const row = graph.nodes.get(key);
          return row && button(
            nodePath2(row),
            () => editing.choosePort(editing.choices.from, key),
            { key, "data-port-choice": key, title: key, disabled: editing.unavailable(row) }
          );
        }),
        button(tr("cancel"), editing.cancel)
      );
    }
    return { useRelations, RelationList, PortChoices };
  }

  // src/client/views/canvas-finder.js
  var batch = 30;
  function createCanvasFinder({ React, tr }) {
    const h = React.createElement;
    return function CanvasFinder({ nodes, onFinish }) {
      const dialog = React.useRef(null), input = React.useRef(null), list = React.useRef(null);
      const nextFocus = React.useRef(null);
      const [query, setQuery] = React.useState("");
      const [limit, setLimit] = React.useState(batch);
      const found = React.useMemo(() => {
        const term = query.trim().toLowerCase(), matches = [];
        for (const row of nodes.values()) {
          if (term && !row.title.toLowerCase().includes(term)) continue;
          matches.push(row);
          if (matches.length > limit) break;
        }
        return matches;
      }, [nodes, query, limit]);
      React.useLayoutEffect(() => {
        dialog.current.showModal();
        input.current.focus();
      }, []);
      React.useLayoutEffect(() => {
        if (nextFocus.current === null) return;
        list.current.children[nextFocus.current]?.focus();
        nextFocus.current = null;
      }, [found]);
      function finish(row) {
        dialog.current.close();
        onFinish(row);
      }
      return h(
        "dialog",
        {
          className: "cb-canvas-finder",
          ref: dialog,
          "aria-label": tr("canvasFind"),
          onCancel: (e) => {
            e.preventDefault();
            finish(null);
          }
        },
        h(
          "header",
          null,
          h("strong", null, tr("canvasFind")),
          h("button", { type: "button", className: "cb-icon-btn", "aria-label": tr("close"), onClick: () => finish(null) }, "×")
        ),
        h(
          "label",
          null,
          tr("canvasFindByName"),
          h("input", {
            type: "search",
            ref: input,
            value: query,
            onChange: (e) => {
              setQuery(e.target.value);
              setLimit(batch);
            },
            onKeyDown: (e) => {
              if (e.nativeEvent.isComposing || !found.length) return;
              if (e.key === "Enter") {
                e.preventDefault();
                finish(found[0]);
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                list.current.firstElementChild.focus();
              }
            }
          })
        ),
        !found.length && h("p", { role: "status" }, tr("noMatch")),
        h(
          "div",
          { className: "cb-canvas-find-results", ref: list },
          found.slice(0, limit).map((row) => h("button", {
            type: "button",
            key: row.key,
            "data-canvas-find-node": row.key,
            onClick: () => finish(row)
          }, nodePath2(row)))
        ),
        found.length > limit && h("button", {
          type: "button",
          className: "cb-link",
          onClick: () => {
            nextFocus.current = limit;
            setLimit(limit + batch);
          }
        }, tr("canvasMoreNodes"))
      );
    };
  }

  // src/client/views/free-canvas.js
  var gap = 22;
  var arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  var byCreation = (a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || "").localeCompare(b.createdAt || "") || a.id.localeCompare(b.id);
  function layout(cards, positions, frames, scope) {
    const ordered = cards.filter((card) => card.status === scope).sort(byCreation);
    const ids = new Set(ordered.map((card) => card.id));
    const heightOf = (id) => frames?.get(id)?.height ?? noteHeight;
    const places = /* @__PURE__ */ new Map();
    const columns = Array.from({ length: 3 }, (_, i) => ({
      x: gap + i * (frameWidth + gap),
      nextY: gap,
      obstacles: [],
      index: 0
    }));
    for (const p of positions.filter((p2) => ids.has(p2.id)).sort((a, b) => a.y - b.y)) {
      const box = { ...p, height: heightOf(p.id), width: frameWidth };
      places.set(p.id, box);
      for (const column of columns) {
        if (Math.abs(p.x - column.x) < frameWidth + gap) column.obstacles.push(box);
      }
    }
    ordered.forEach((card, i) => {
      if (places.has(card.id)) return;
      const column = columns[i % columns.length];
      const height = heightOf(card.id);
      let y = column.nextY;
      while (column.index < column.obstacles.length) {
        const obstacle = column.obstacles[column.index];
        if (y + height + gap <= obstacle.y) break;
        y = Math.max(y, obstacle.y + obstacle.height + gap);
        column.index++;
      }
      places.set(card.id, { id: card.id, x: column.x, y, width: frameWidth, height, rev: 0, z: 0 });
      column.nextY = y + height + gap;
    });
    return places;
  }
  function cameraKey(scope) {
    return "dsh-cardbench.canvas.camera.v1." + scope;
  }
  function readCamera(scope) {
    try {
      const camera = JSON.parse(window.sessionStorage.getItem(cameraKey(scope)));
      if (Number.isFinite(camera?.x) && Number.isFinite(camera.y) && camera.scale > 0 && camera.scale <= 3) return camera;
    } catch {
    }
    return { x: 0, y: 0, scale: 1 };
  }
  function createFreeCanvas({ React, tr, controller }) {
    const h = React.createElement;
    const { Frame, WireLayer, ArrowMarker } = createFrameViews({ React, tr });
    const { useRelations, RelationList, PortChoices } = createCanvasRelations({ React, tr, controller });
    const CanvasFinder = createCanvasFinder({ React, tr });
    return function FreeCanvas({ cards, visible, renderNote, scope, target, onOpenNode, onRevealCard, toolsId }) {
      const positions = controller.useStore((state) => state.positions);
      const threads = controller.useStore((state) => state.threads);
      const edges = controller.useStore((state) => state.edges);
      const [folds, setFolds] = React.useState(() => /* @__PURE__ */ new Map());
      const [branch, setBranch] = React.useState(null);
      const [branchFolds, setBranchFolds] = React.useState(() => /* @__PURE__ */ new Map());
      const listOrigin = React.useRef(null), handledTarget = React.useRef(null);
      const previewLine = React.useRef(null), sourceLabel = React.useRef(null), branchBox = React.useRef(null);
      const surface = React.useRef(null);
      const hits = React.useMemo(() => createPortHitTest(surface), []);
      const preview = React.useMemo(() => createLinkPreview(previewLine, hits), [hits]);
      const previewMarker = "cb-link-arrow-" + React.useId();
      const [branchWidth, setBranchWidth] = React.useState(frameWidth);
      const dragPaint = React.useRef(null), focusRequest = React.useRef(null);
      const frames = React.useMemo(() => scope === "active" ? buildCanvasFrames(cards, edges, controller.getBoardTree, folds) : null, [scope, cards, threads, edges, folds]);
      const visibleIds = React.useMemo(() => new Set(visible.map((card) => card.id)), [visible]);
      const editing = useRelations(frames?.graph, edges, visibleIds);
      const liveEditing = React.useRef(editing);
      React.useLayoutEffect(() => {
        liveEditing.current = editing;
      });
      const branchCard = branch && visibleIds.has(branch.cardId) && controller.findCard(branch.cardId);
      const branchModel = React.useMemo(
        () => branchCard ? buildCanvasFrames(cards, edges, controller.getBoardTree, branchFolds, branch) : null,
        [branchCard, cards, threads, edges, branch, branchFolds]
      );
      const branchFrame = branchModel?.frames.get(branch?.cardId);
      const displayModel = branchFrame ? branchModel : frames;
      const picked = displayModel?.graph.nodes.get(editing.picked);
      const selected = picked && visibleIds.has(picked.endpoint.cardId) && displayModel.byKey.get(picked.representative)?.row;
      const selectedKey = selected?.key;
      const connections = React.useMemo(
        () => frames && canvasConnections(frames, visibleIds, selectedKey, editing.all),
        [frames, visibleIds, selectedKey, editing.all]
      );
      const branchConnections = React.useMemo(
        () => branchModel && canvasConnections(branchModel, visibleIds, selectedKey, editing.all),
        [branchModel, visibleIds, selectedKey, editing.all]
      );
      const branchPlaces = React.useMemo(() => branchFrame && /* @__PURE__ */ new Map([[
        branch.cardId,
        { x: 0, y: 0, width: branchWidth, height: branchFrame.height }
      ]]), [branchFrame, branchWidth]);
      React.useLayoutEffect(() => {
        if (!branchBox.current) return;
        const box = branchBox.current;
        const measure = () => setBranchWidth(box.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(box);
        return () => observer.disconnect();
      }, [Boolean(branchFrame)]);
      const places = React.useMemo(() => layout(cards, positions, frames?.frames, scope), [cards, positions, frames, scope]);
      const focusedControl = React.useRef(null);
      const toolbar = React.useRef(null);
      const world = React.useRef(null);
      const zoomLabel = React.useRef(null);
      const camera = React.useRef(null);
      if (!camera.current) camera.current = readCamera(scope);
      const windowed = scope === "active" && visible.length > 20;
      const latestBounds = React.useRef(null);
      if (windowed && !latestBounds.current) latestBounds.current = rootRenderBounds(camera.current, window.innerWidth, window.innerHeight);
      const scene = React.useRef(null);
      const [, setRenderBounds] = React.useState(null);
      const [finding, setFinding] = React.useState(false);
      const gesture = React.useRef(null);
      const keyboardGrip = React.useRef(null);
      const skipClick = React.useRef(false);
      const [placing, setPlacing] = React.useState(null);
      const [pending, setPending] = React.useState(() => /* @__PURE__ */ new Map());
      const displayPlaces = React.useMemo(() => {
        if (!pending.size) return places;
        const next = new Map(places);
        for (const [id, preview2] of pending) {
          const saved = places.get(id);
          if (saved?.rev === preview2.rev) next.set(id, { ...saved, ...preview2 });
        }
        return next;
      }, [pending, places]);
      const ordered = React.useMemo(
        () => visible.slice().sort((a, b) => (places.get(a.id).z || 0) - (places.get(b.id).z || 0)),
        [visible, places]
      );
      let drawOrder = ordered, pinned = null;
      if (windowed && !branchFrame) {
        const stage = surface.current;
        pinned = new Set(pending.keys());
        pinned.add(picked?.endpoint.cardId);
        pinned.add(frames.graph.nodes.get(editing.source)?.endpoint.cardId);
        pinned.add(placing?.id);
        if (stage?.contains(stage.ownerDocument.activeElement)) {
          pinned.add(stage.ownerDocument.activeElement.closest("[data-canvas-id]")?.dataset.canvasId);
        }
        pinned.add(stage?.querySelector("[data-canvas-id][data-held]")?.dataset.canvasId);
        drawOrder = rootsInBounds(ordered, displayPlaces, latestBounds.current, pinned);
      }
      React.useLayoutEffect(() => {
        scene.current = pinned && { ordered, places: displayPlaces, pinned, mounted: drawOrder };
      });
      const wirePlaces = React.useMemo(() => connections?.wires.length ? new Map(visible.map((card) => [card.id, displayPlaces.get(card.id)])) : null, [connections, visible, displayPlaces]);
      const visibleKey = React.useMemo(() => visible.map((card) => card.id).sort().join("|"), [visible]);
      function saveCamera() {
        try {
          window.sessionStorage.setItem(cameraKey(scope), JSON.stringify(camera.current));
        } catch {
        }
      }
      function syncBounds(next) {
        if (!windowed) return;
        const stage = surface.current;
        if (!stage) return;
        const rect = rootRenderBounds(next, stage.clientWidth, stage.clientHeight);
        const previous = latestBounds.current;
        if (previous && rect.left === previous.left && rect.top === previous.top && rect.right === previous.right && rect.bottom === previous.bottom) return;
        latestBounds.current = rect;
        const current = scene.current;
        if (!current) return;
        const nextCards = rootsInBounds(current.ordered, current.places, rect, current.pinned);
        if (nextCards.length === current.mounted.length && nextCards.every((card, i) => card === current.mounted[i])) return;
        setRenderBounds(rect);
      }
      function displayCamera(next, save = false) {
        hits.invalidate();
        camera.current = next;
        paintCamera(world.current, zoomLabel.current, next);
        syncBounds(next);
        preview.repaint();
        if (save) saveCamera();
      }
      function fit() {
        if (!visible.length) return;
        const w = surface.current.clientWidth, height = surface.current.clientHeight;
        let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
        for (const card of visible) {
          const { x, y, height: height2 } = displayPlaces.get(card.id);
          left = Math.min(left, x);
          right = Math.max(right, x + frameWidth);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y + height2);
        }
        const available = Math.max(16, height - 12);
        const scale = Math.max(1e-5, Math.min(1, (w - 32) / (right - left), (available - 16) / (bottom - top)));
        displayCamera({
          x: (w - (right - left) * scale) / 2 - left * scale,
          y: (available - (bottom - top) * scale) / 2 - top * scale,
          scale
        }, true);
      }
      function zoom(factor, point) {
        const center = point || { x: surface.current.clientWidth / 2, y: surface.current.clientHeight / 2 };
        displayCamera(zoomAt(camera.current, center, factor, 0.025), !point);
      }
      React.useLayoutEffect(() => {
        displayCamera(camera.current);
        const stopWheel = watchCanvasWheel(surface.current, zoom, () => Boolean(gesture.current), saveCamera);
        const observer = new ResizeObserver(() => {
          hits.invalidate();
          syncBounds(camera.current);
          preview.repaint();
        });
        observer.observe(surface.current);
        return () => {
          observer.disconnect();
          stopWheel();
        };
      }, [scope, windowed]);
      React.useLayoutEffect(() => {
        if (placing && !visibleIds.has(placing.id)) setPlacing(null);
        const { x, y, scale } = camera.current;
        const { clientWidth: w, clientHeight: height } = surface.current;
        if (!gesture.current && w && height && !visible.some((card) => {
          const p = places.get(card.id);
          return p.x * scale + x < w && (p.x + frameWidth) * scale + x > 0 && p.y * scale + y < height && (p.y + p.height) * scale + y > 0;
        })) fit();
      }, [visibleKey]);
      React.useEffect(() => {
        if (scope !== "active") return;
        function placement() {
          const { x, y, scale } = camera.current;
          const stage = surface.current;
          const left = Math.round((stage.clientWidth / 2 - x) / scale - frameWidth / 2);
          const top = Math.round((stage.clientHeight / 2 - y) / scale - noteHeight / 2);
          const all = [...places.values()];
          for (let i = 0; ; i++) {
            const px = left + i % 3 * (frameWidth + gap), py = top + Math.floor(i / 3) * (noteHeight + gap);
            if (!all.some((p) => Math.abs(p.x - px) < frameWidth + 6 && p.y < py + noteHeight + 6 && py < p.y + p.height + 6)) return { x: px, y: py };
          }
        }
        controller.elements.canvasPlacement = placement;
        return () => {
          if (controller.elements.canvasPlacement === placement) controller.elements.canvasPlacement = null;
        };
      }, [places, scope]);
      async function move(p, x, y) {
        x = Math.round(x);
        y = Math.round(y);
        if (pending.has(p.id) || x === p.x && y === p.y) return;
        setPending((current) => new Map(current).set(p.id, { x, y, rev: p.rev }));
        try {
          await controller.moveCard(p.id, x, y, p.rev);
        } finally {
          setPending((current) => {
            const next = new Map(current);
            next.delete(p.id);
            return next;
          });
        }
      }
      function sourceAnchor() {
        if (!editing.pending) return null;
        return surface.current?.querySelector('[data-port="' + CSS.escape(editing.source) + '"]') ?? sourceLabel.current;
      }
      function onPointerMove(e) {
        if (!e.isPrimary || !editing.source || e.pointerType === "touch" && !e.buttons) return;
        const port = sourceAnchor();
        if (port && !editing.choices) preview.point(port, e.clientX, e.clientY, e.pointerType);
      }
      React.useLayoutEffect(() => {
        hits.invalidate();
        if (gesture.current && !gesture.current.target.isConnected) gesture.current.cancel();
        const anchor = sourceAnchor();
        if (!anchor || editing.choices) {
          preview.clear();
          return;
        }
        preview.repaint(anchor);
      });
      React.useLayoutEffect(() => () => {
        gesture.current?.cancel();
        preview.clear();
      }, [preview, scope]);
      function onPointerDown(e) {
        keyboardGrip.current = null;
        skipClick.current = false;
        if (placing || !e.isPrimary || e.button !== 0) return;
        if (editing.choices || e.target.closest(".cb-canvas-proxies, dialog")) return;
        const ports = frames ? hits.at(e.clientX, e.clientY, e.pointerType, editing.source) : [];
        const nativePort = e.target.closest("[data-port]");
        if (ports.length || nativePort) {
          const port = ports[0] || nativePort;
          if (!ports.length && !editing.source) return;
          const row = frames.graph.nodes.get(port.dataset.port);
          const source = editing.source || (ports.length === 1 ? row.key : null);
          const startX2 = e.clientX, startY2 = e.clientY;
          gesture.current?.cancel();
          if (!editing.source && source) editing.start(row);
          const origin = editing.source ? sourceAnchor() : port;
          if (source && origin) preview.point(origin, startX2, startY2, e.pointerType);
          gesture.current = trackCanvasGesture(e, port, {
            finish(dx, dy, moved) {
              gesture.current = null;
              skipClick.current = true;
              const current = liveEditing.current;
              if (current.source !== source) return;
              if (!source) current.finishPorts(null, ports);
              else if (!moved && editing.source && !ports.length && nativePort?.dataset.port === source) current.cancel();
              else if (moved || editing.source) current.finishPorts(source, hits.at(startX2 + dx, startY2 + dy, e.pointerType, source));
              if (e.pointerType === "touch") preview.clear();
            },
            cancel() {
              gesture.current = null;
              skipClick.current = true;
              preview.clear();
              editing.cancel();
            }
          });
          return;
        }
        if (branchFrame) return;
        const grip = e.target.closest(".cb-drag-handle");
        if (!grip && !e.target.classList.contains("cb-canvas-ground")) return;
        const slot = grip?.closest("[data-canvas-id]");
        const p = slot && places.get(slot.dataset.canvasId);
        if (p && pending.has(p.id)) return;
        gesture.current?.cancel();
        const from = camera.current;
        const startX = e.clientX, startY = e.clientY;
        function paintMove(dx, dy) {
          if (slot) {
            slot.dataset.held = "";
            slot.style.transform = "translate(" + (p.x + dx / from.scale - slot.offsetLeft) + "px," + (p.y + dy / from.scale - slot.offsetTop) + "px)";
            dragPaint.current?.(p.id, { x: p.x + dx / from.scale, y: p.y + dy / from.scale });
          } else displayCamera({ ...from, x: from.x + dx, y: from.y + dy });
        }
        function clear() {
          gesture.current = null;
          if (slot) {
            delete slot.dataset.held;
            slot.style.removeProperty("transform");
            dragPaint.current?.(p.id);
          }
        }
        gesture.current = trackCanvasGesture(e, grip || e.target, {
          paint: paintMove,
          finish(dx, dy, moved) {
            clear();
            skipClick.current = Boolean(p) || moved;
            if (!moved) {
              if (p) setPlacing(p);
              else if (editing.source) editing.finishPorts(editing.source, []);
              return;
            }
            if (p) {
              const bounds = surface.current.getBoundingClientRect();
              const x = startX + dx, y = startY + dy;
              if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
                void move(p, p.x + dx / from.scale, p.y + dy / from.scale);
              }
            } else displayCamera({ ...from, x: from.x + dx, y: from.y + dy }, true);
          },
          cancel() {
            clear();
            if (!slot && world.current) displayCamera(from);
          }
        });
      }
      function onClick(e) {
        if (skipClick.current && e.detail) {
          e.stopPropagation();
          return;
        }
        if (e.target.closest(".cb-canvas-tools, .cb-canvas-prompt, .cb-canvas-proxies, dialog")) return;
        if (!placing && editing.source && !e.target.closest("button, a, input, select") && e.target.closest(".cb-frame, .cb-branch-frame, .cb-canvas-branch")) {
          e.stopPropagation();
          editing.finishPorts(editing.source, []);
          return;
        }
        if (placing) {
          e.stopPropagation();
          if (e.target.closest(".cb-drag-handle")?.closest("[data-canvas-id]")?.dataset.canvasId !== placing.id) {
            const target2 = e.target.getBoundingClientRect();
            const pointer = e.detail ? e : { clientX: target2.left + target2.width / 2, clientY: target2.top + target2.height / 2 };
            const point = worldPoint(camera.current, viewportPoint(surface.current, pointer));
            void move(placing, point.x - frameWidth / 2, point.y - 24);
          }
          setPlacing(null);
        } else if (e.target.closest(".cb-drag-handle")) {
          const id = e.target.closest("[data-canvas-id]").dataset.canvasId;
          if (!pending.has(id)) setPlacing(places.get(id));
        }
      }
      function reveal(control) {
        const card = control.closest("[data-canvas-id]");
        if (!card || gesture.current) return;
        const clip = surface.current.getBoundingClientRect();
        const cardBox = card.getBoundingClientRect();
        const bottom = clip.bottom;
        const box = cardBox.width <= clip.width - 8 && cardBox.height <= bottom - clip.top - 8 ? cardBox : control.getBoundingClientRect();
        const dx = Math.max(0, clip.left + 4 - box.left) - Math.max(0, box.right - clip.right + 4);
        const dy = Math.max(0, clip.top + 4 - box.top) - Math.max(0, box.bottom - bottom + 4);
        if (dx || dy) {
          const from = camera.current;
          displayCamera({ ...from, x: from.x + dx, y: from.y + dy }, true);
        }
      }
      React.useLayoutEffect(() => {
        const grip = keyboardGrip.current;
        if (!grip) return;
        if (grip.isConnected && grip === grip.ownerDocument.activeElement) reveal(grip);
        if (!pending.has(grip.closest("[data-canvas-id]")?.dataset.canvasId)) keyboardGrip.current = null;
      }, [pending, places]);
      const branchOrigin = React.useRef(null);
      function requestControl(attribute, key) {
        focusRequest.current = "[" + attribute + '="' + CSS.escape(key) + '"]';
      }
      function focusBranch(row, origin = ["data-canvas-select", row.key]) {
        if (!branchFrame) branchOrigin.current = origin;
        setBranchFolds(/* @__PURE__ */ new Map([[row.key, false]]));
        editing.close();
        setPlacing(null);
        setBranch(row.endpoint);
        requestControl("data-canvas-select", row.key);
      }
      function returnToCanvas() {
        if (branchOrigin.current) requestControl(...branchOrigin.current);
        setBranch(null);
      }
      const requestedReveal = React.useRef(null), preserveCamera = React.useRef(false);
      function locate(row) {
        if (!row) return;
        if (!visibleIds.has(row.endpoint.cardId)) {
          requestedReveal.current = row.key;
          onRevealCard?.(row.endpoint.cardId);
          return;
        }
        editing.select(row.key);
        editing.close();
        if (row.depth > 5) {
          let parent = row.parent;
          while (parent && !frames.graph.nodes.has(parent.key)) parent = parent.parent;
          focusBranch(parent ?? row, ["data-canvas-tools-toggle", ""]);
          requestControl("data-canvas-select", row.key);
          return;
        }
        setBranch(null);
        setFolds((previous) => {
          const next = new Map(previous);
          for (let parent = row.parent; parent; parent = parent.parent) next.set(parent.key, false);
          return next;
        });
        requestControl("data-canvas-select", row.key);
      }
      function dismissList() {
        editing.close();
        const origin = listOrigin.current;
        if (origin?.isConnected) origin.focus({ preventScroll: true });
        else surface.current?.closest(".cb-root")?.querySelector("[data-canvas-tools-toggle]")?.focus({ preventScroll: true });
      }
      function showList(links, origin) {
        listOrigin.current = toolbar.current?.contains(origin) ? surface.current.closest(".cb-root")?.querySelector("[data-canvas-tools-toggle]") : origin || surface.current.ownerDocument.activeElement;
        editing.show(links);
      }
      function openOutline(endpoint2, addChild = false) {
        onOpenNode?.(endpoint2, addChild, {
          camera: { ...camera.current },
          folds: [...folds],
          branch,
          branchFolds: [...branchFolds],
          all: editing.all,
          directed: editing.directed,
          list: editing.list,
          branchOrigin: branchOrigin.current,
          branchScroll: branchBox.current?.parentElement.scrollTop ?? 0
        });
      }
      React.useLayoutEffect(() => {
        const row = frames?.graph.nodes.get(requestedReveal.current);
        if (row && visibleIds.has(row.endpoint.cardId)) {
          requestedReveal.current = null;
          locate(row);
        }
        if (!target || handledTarget.current === target || !frames) return;
        const endpoint2 = frames.graph.nodes.get(endpointKey(target)) ?? frames.frames.get(target.cardId)?.row;
        if (!endpoint2) return;
        if (!visibleIds.has(target.cardId)) {
          onRevealCard?.(target.cardId);
          return;
        }
        handledTarget.current = target;
        const view = target.canvasView;
        if (!view) {
          locate(endpoint2);
          return;
        }
        editing.pick(endpoint2.key);
        editing.restore(view);
        setFolds(new Map(view.folds));
        setBranchFolds(new Map(view.branchFolds));
        setBranch(view.branch ?? null);
        branchOrigin.current = view.branchOrigin;
        if (view.camera) displayCamera(view.camera, true);
        preserveCamera.current = true;
        requestControl("data-canvas-select", endpoint2.key);
      }, [target, frames, visibleIds]);
      React.useLayoutEffect(() => {
        const previous = focusedControl.current;
        if (previous && !previous.isConnected) {
          focusedControl.current = null;
          const stage = surface.current;
          if (!focusRequest.current && stage.ownerDocument.activeElement === stage.ownerDocument.body) {
            stage.focus({ preventScroll: true });
          }
        }
        if (!focusRequest.current) return;
        const control = surface.current.closest(".cb-root")?.querySelector(focusRequest.current);
        if (!control) return;
        focusRequest.current = null;
        control.focus({ preventScroll: true });
        if (!preserveCamera.current) {
          if (branchFrame) control.scrollIntoView({ block: "nearest", inline: "nearest" });
          else reveal(control);
        } else if (branchBox.current) branchBox.current.parentElement.scrollTop = target?.canvasView?.branchScroll ?? 0;
        preserveCamera.current = false;
      });
      React.useEffect(() => {
        if (branch && !branchFrame) setBranch(null);
      }, [branch, branchFrame]);
      const controls = {
        editing,
        selected: selectedKey,
        select: (row) => editing.pick(row.key),
        open: openOutline,
        proxy: showList,
        fold(row) {
          const current = branchFrame ? branchModel : frames;
          const update = branchFrame ? setBranchFolds : setFolds;
          update((previous) => new Map(previous).set(row.key, !current.folded.has(row.key)));
          editing.close();
        }
      };
      function onKey(e) {
        if (e.key === "Escape" && (editing.source || editing.choices)) {
          e.preventDefault();
          e.stopPropagation();
          editing.cancel();
          return;
        }
        if (e.key === "Escape" && placing) {
          e.preventDefault();
          e.stopPropagation();
          setPlacing(null);
          return;
        }
        if (branchFrame) {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            const parent = branchFrame.row.visibleAncestor;
            if (parent) focusBranch(parent);
            else returnToCanvas();
          }
          return;
        }
        const delta = arrows[e.key];
        const grip = e.target.closest(".cb-drag-handle");
        if (!delta || !grip && e.target !== surface.current) return;
        e.preventDefault();
        const step = e.shiftKey ? 32 : 8;
        if (grip) {
          const p = places.get(grip.closest("[data-canvas-id]").dataset.canvasId);
          keyboardGrip.current = grip;
          setPlacing(null);
          void move(p, p.x + delta[0] * step, p.y + delta[1] * step);
        } else {
          const from = camera.current;
          displayCamera({ ...from, x: from.x - delta[0] * step * 3, y: from.y - delta[1] * step * 3 }, true);
        }
      }
      const trail = [];
      for (let row = branchFrame?.row; row; row = row.parent) trail.push(row);
      trail.reverse();
      const crumbs = trail.length > 4 ? [trail[0], null, ...trail.slice(-2)] : trail;
      return h(
        "div",
        { className: "cb-canvas-shell" },
        h(
          "div",
          {
            className: "cb-free-canvas",
            ref: surface,
            tabIndex: 0,
            role: "region",
            "aria-label": tr("canvasView"),
            onPointerDown,
            onPointerMove,
            onPointerLeave: () => preview.clear(),
            onScrollCapture: () => {
              hits.invalidate();
              preview.repaint();
            },
            onKeyDown: onKey,
            onFocusCapture: (e) => {
              focusedControl.current = e.target;
              if (!e.target.matches(":focus-visible")) return;
              if (!preserveCamera.current) reveal(e.target);
              const origin = sourceAnchor();
              if (origin && e.target.matches("[data-port]")) {
                const box = e.target.getBoundingClientRect();
                preview.point(origin, box.x + box.width / 2, box.y + box.height / 2);
              } else preview.clear();
            },
            onContextMenu: (e) => {
              if (editing.source || gesture.current) {
                e.preventDefault();
                gesture.current?.cancel();
                editing.cancel();
                return;
              }
              const wire = e.target.closest("[data-wire]"), port = e.target.closest("[data-port]");
              if (!wire && !port) return;
              e.preventDefault();
              const graph = (branchModel || frames).graph;
              const links = wire ? (branchConnections || connections).wires.find((item) => item.key === wire.dataset.wire)?.links : graph.links.filter((link) => [link.a, link.b, link.start, link.end].some((row) => row.key === port.dataset.port));
              if (links?.length) showList(links, port);
            },
            onClickCapture: onClick,
            "data-placing": placing ? "" : void 0
          },
          h("div", { className: "cb-canvas-ground", "aria-hidden": true }),
          h("div", { className: "cb-canvas-world", ref: world }, !branchFrame && drawOrder.map((card) => {
            const p = displayPlaces.get(card.id);
            const frame = frames?.frames.get(card.id);
            return h(
              "div",
              {
                key: card.id,
                className: "cb-canvas-slot",
                "data-canvas-id": card.id,
                style: { left: p.x, top: p.y, width: frameWidth, height: p.height }
              },
              frame ? h(Frame, { frame, model: frames, connections, controls, renderNote: (options) => renderNote(card, options) }) : renderNote(card)
            );
          }), !branchFrame && connections?.wires.length > 0 && h(WireLayer, {
            model: frames,
            wires: connections.wires,
            places: wirePlaces,
            dragPaint,
            choose: showList,
            selected: selectedKey
          })),
          branchFrame && h(
            "div",
            { className: "cb-canvas-branch", "data-native-wheel": "" },
            h(
              "nav",
              { className: "cb-canvas-trail", "aria-label": tr("treePath") },
              h("button", { type: "button", className: "cb-link", "data-canvas-home": "", onClick: returnToCanvas }, tr("canvasReturn")),
              crumbs.map((row) => row === null ? h("span", { key: "ellipsis", "aria-hidden": true }, "…") : h(
                React.Fragment,
                { key: row.key },
                h("span", { "aria-hidden": true }, "›"),
                row === branchFrame.row || !branchModel.graph.nodes.has(row.key) ? h("span", { "aria-current": row === branchFrame.row ? "location" : void 0 }, row.title) : h("button", { type: "button", className: "cb-link", onClick: () => focusBranch(row) }, row.title)
              ))
            ),
            h(
              "div",
              { className: "cb-branch-frame", ref: branchBox, style: { height: branchFrame.height } },
              h(Frame, { frame: branchFrame, model: branchModel, connections: branchConnections, controls }),
              branchConnections.wires.length > 0 && h(WireLayer, {
                model: branchModel,
                wires: branchConnections.wires,
                places: branchPlaces,
                dragPaint,
                choose: showList,
                selected: selectedKey
              })
            )
          ),
          frames && h(
            "svg",
            { className: "cb-canvas-preview", "aria-hidden": true },
            h("defs", null, h(ArrowMarker, { id: previewMarker })),
            h("path", { ref: previewLine, "data-canvas-preview": "", markerEnd: editing.directed ? "url(#" + previewMarker + ")" : void 0 })
          ),
          frames && editing.list && h(RelationList, { graph: frames.graph, editing, locate, dismiss: dismissList }),
          frames && editing.choices && h(PortChoices, { graph: frames.graph, editing }),
          placing && h(
            "div",
            { className: "cb-canvas-prompt", role: "status", "data-native-wheel": "" },
            tr("canvasPlace"),
            " ",
            h("button", { type: "button", className: "cb-link", onClick: () => setPlacing(null) }, tr("cancel"))
          )
        ),
        frames && finding && h(CanvasFinder, { nodes: frames.graph.nodes, onFinish: (row) => {
          setFinding(false);
          if (row) locate(row);
          else surface.current.closest(".cb-root")?.querySelector("[data-canvas-tools-toggle]")?.focus({ preventScroll: true });
        } }),
        frames && (editing.pending || editing.notice || editing.canUndo) && h(
          "div",
          { className: "cb-canvas-prompt cb-relation-status", role: "status" },
          h("span", { ref: sourceLabel, "data-link-source": editing.pending?.key }, editing.pending ? tr(editing.directed ? "netLinking" : "netUndirectedLinking").replace("{title}", () => nodePath2(editing.pending)) : editing.notice),
          editing.pending && h("button", { type: "button", className: "cb-link", onClick: editing.cancel }, tr("cancel")),
          editing.canUndo && h("button", { type: "button", className: "cb-link", "data-canvas-undo": "", onClick: editing.undo }, tr("undo"))
        ),
        h(
          "div",
          {
            className: "cb-canvas-tools",
            id: toolsId,
            popover: "auto",
            role: "group",
            "aria-label": tr("canvasTools"),
            ref: toolbar,
            "data-native-wheel": ""
          },
          frames && h(
            React.Fragment,
            null,
            h("button", { type: "button", className: "cb-btn", "aria-haspopup": "dialog", onClick: () => {
              toolbar.current.hidePopover();
              editing.close();
              setFinding(true);
            } }, tr("canvasFind")),
            h("button", {
              type: "button",
              className: "cb-btn",
              "data-canvas-all-links": "",
              "aria-pressed": !editing.all,
              disabled: !selected && editing.all,
              onClick: () => editing.setAll(!editing.all)
            }, tr("canvasSelectionLinks")),
            h("button", {
              type: "button",
              className: "cb-btn",
              "data-canvas-links": "",
              "aria-expanded": editing.list === "all",
              onClick: (e) => {
                toolbar.current.hidePopover();
                editing.list === "all" ? dismissList() : showList(null, e.currentTarget);
              }
            }, tr("netLinks")),
            h("label", { className: "cb-mode-choice" }, tr("netMode"), h(
              "select",
              {
                value: editing.directed ? "directed" : "undirected",
                "data-canvas-mode": "",
                "aria-label": tr("netMode"),
                title: tr(editing.supports ? "netMode" : "netUpdateHost"),
                disabled: !editing.supports,
                onChange: (e) => {
                  editing.cancel();
                  editing.setDirected(e.target.value === "directed");
                }
              },
              h("option", { value: "directed" }, tr("netDirected")),
              h("option", { value: "undirected" }, tr("netUndirected"))
            )),
            selected?.hasChildren && selected.key !== branchFrame?.row.key && h("button", {
              type: "button",
              className: "cb-btn",
              "data-canvas-focus": selected.key,
              onClick: () => {
                toolbar.current.hidePopover();
                focusBranch(selected);
              }
            }, tr("canvasFocusBranch").replace("{title}", () => selected.title)),
            selected && h("button", {
              type: "button",
              className: "cb-btn",
              "data-canvas-add-child": "",
              disabled: !selected.writable || !controller.mayWriteCard(selected.endpoint.cardId, "createNode"),
              onClick: () => {
                toolbar.current.hidePopover();
                openOutline(selected.endpoint, true);
              }
            }, tr("treeAddChild"))
          ),
          !branchFrame && h(
            "div",
            { className: "cb-canvas-zoom" },
            h("button", { type: "button", className: "cb-btn", onClick: () => {
              toolbar.current.hidePopover();
              fit();
            } }, tr("canvasFit")),
            h("button", { type: "button", className: "cb-btn", "aria-label": tr("canvasZoomOut"), onClick: () => zoom(1 / 1.25) }, "−"),
            h("span", { ref: zoomLabel }, Math.round(camera.current.scale * 100) + "%"),
            h("button", { type: "button", className: "cb-btn", "aria-label": tr("canvasZoomIn"), onClick: () => zoom(1.25) }, "+")
          )
        )
      );
    };
  }

  // src/client/views/node-deletion.js
  function createNodeDeletionView({ React, controller, tr }) {
    const h = React.createElement;
    const count = (key, value) => tr(key).replace("{n}", String(value));
    const button = (label, onClick, props) => h("button", { type: "button", className: "cb-btn", onClick, ...props }, label);
    function DeletionDialog({ target, journal }) {
      const modal = React.useRef(null);
      const cancel = React.useRef(null);
      const executing = React.useRef(false);
      const [mode, setMode] = React.useState(journal?.mode || "node");
      const [preview, setPreview] = React.useState(null);
      const [revision, setRevision] = React.useState(0);
      const [error, setError] = React.useState("");
      const [loading, setLoading] = React.useState(true);
      const [working, setWorking] = React.useState(false);
      const [gone, setGone] = React.useState(false);
      const [unconfirmed, setUnconfirmed] = React.useState(null);
      const [hasChildren, setHasChildren] = React.useState(false);
      const plan = journal || unconfirmed || preview?.mode === mode && preview;
      const root = target.nodeId === target.cardId;
      controller.useStore((s) => s.operations);
      controller.useStore((s) => s.archiveOperations);
      const blocked2 = !controller.mayWriteCard(target.cardId, "deleteNode", plan?.token);
      const active = () => controller.getSnapshot().deleteTarget === target;
      const close = () => controller.set({ deleteTarget: null });
      React.useLayoutEffect(() => {
        const dialog = modal.current;
        dialog.showModal();
        cancel.current.focus();
        return () => dialog.close();
      }, []);
      function describe(failure) {
        const nativeReason = failure.data?.reason || failure.code;
        if (nativeReason === "node_delete_session_busy") return tr("deleteSessionBusy");
        if (nativeReason === "node_delete_session_unavailable") return tr("deleteSessionUnsupported");
        if (failure.code === "stale_revision") return tr("deleteScopeChanged");
        if (failure.code === "not_found") return tr("deleteTargetGone");
        if (failure.code === "node_delete_pending") {
          const pending = failure.data?.plan;
          const hint = tr(pending?.pending ? "deleteUnfinished" : "deleteBlocked");
          return failure.data?.message ? hint + " " + failure.data.message : hint;
        }
        return failure.message || tr("errGeneric");
      }
      React.useEffect(() => {
        if (journal) {
          setPreview(null);
          setUnconfirmed(null);
          return;
        }
        if (gone || unconfirmed || executing.current) return;
        const request = new AbortController();
        setLoading(true);
        controller.planNodeDeletion(target, mode, request.signal).then((next) => {
          if (request.signal.aborted) return;
          setPreview(next);
          setHasChildren(next.directChildren > 0);
        }).catch((failure) => {
          if (request.signal.aborted) return;
          setError(describe(failure));
          if (failure.data?.plan?.pending) void controller.load({ background: true });
          if (failure.code === "not_found") {
            setGone(true);
            void controller.load({ background: true });
          }
        }).finally(() => {
          if (!request.signal.aborted) setLoading(false);
        });
        return () => request.abort();
      }, [target, mode, revision, journal?.token, gone, unconfirmed]);
      function choose(next) {
        setPreview(null);
        setError("");
        setLoading(true);
        setMode(next);
      }
      function retryPreview() {
        setError("");
        setPreview(null);
        setLoading(true);
        setRevision((value) => value + 1);
      }
      async function confirm() {
        if (!plan || gone || blocked2 || executing.current) return;
        executing.current = true;
        setWorking(true);
        setError("");
        try {
          await controller.deleteNode(plan);
          if (!active()) return;
          const panel = modal.current.closest(".cb-root");
          close();
          requestAnimationFrame(() => {
            if (!panel?.isConnected || !panel.ownerDocument.hasFocus()) return;
            const tree = panel.querySelector(".cb-outline-panel:not([hidden]) .cb-tree-rows");
            const parent = target.parentId && tree?.querySelector('[data-node-id="' + CSS.escape(target.parentId) + '"]');
            if (parent) {
              parent.click();
              parent.focus();
              return;
            }
            const next = tree?.querySelector('[aria-selected="true"]') || panel.querySelector('.cb-note-open, .cb-search, [role="tab"][aria-selected="true"]');
            next?.focus({ preventScroll: true });
          });
        } catch (failure) {
          if (!active()) return;
          cancel.current?.focus();
          const stale = failure.code === "stale_revision";
          setError(stale && (journal || failure.data?.reason === "node_delete_session_changed") ? tr("deletePendingScopeChanged") : describe(failure));
          setPreview(null);
          setUnconfirmed(!failure.status || failure.status >= 500 ? plan : null);
          if (failure.code === "not_found") setGone(true);
          else if (stale) {
            setMode(plan.mode);
            setRevision((value) => value + 1);
          }
        } finally {
          executing.current = false;
          if (active()) setWorking(false);
        }
      }
      const title = tr("deleteNodeQuestion").replace("{title}", () => plan?.title || target.title);
      const path = Array.isArray(plan?.path) ? plan.path.join(" › ") : target.path;
      const scope = journal?.mode || mode;
      const metric = (label, value) => h("div", null, h("dt", null, tr(label)), h("dd", null, String(value)));
      const radio = (value, label) => h("label", null, h("input", {
        type: "radio",
        name: "cb-delete-scope",
        checked: mode === value,
        disabled: working,
        onChange: () => choose(value)
      }), tr(label));
      function modalKey(event) {
        event.stopPropagation();
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll("input:checked:enabled,button:enabled");
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && event.target === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && event.target === last) {
          event.preventDefault();
          first.focus();
        }
      }
      return h(
        "dialog",
        {
          ref: modal,
          className: "cb-archive-dialog cb-delete-dialog",
          role: "alertdialog",
          "aria-label": title,
          "aria-describedby": "cb-delete-effect",
          onKeyDown: modalKey,
          onCancel: (event) => {
            event.preventDefault();
            close();
          }
        },
        h("h3", null, title),
        !root && path && h("p", { className: "cb-muted", "aria-label": tr("treePath") }, path),
        !journal && !unconfirmed && hasChildren && h(
          "fieldset",
          null,
          h("legend", null, tr("deleteScope")),
          radio("node", "deleteOnlyNode"),
          radio("subtree", "deleteWholeSubtree")
        ),
        h(
          "div",
          { id: "cb-delete-effect", "aria-live": "polite" },
          journal && h("p", null, tr("deleteResumeHint")),
          unconfirmed && !journal && h("p", null, tr("deleteLostReply")),
          plan && h(
            React.Fragment,
            null,
            root && h("p", null, tr("deleteCardContent")),
            plan.directChildren > 0 && h("p", null, scope === "subtree" ? tr("deleteSubtreeEffect") : count(root ? "deletePromoteCards" : "deletePromoteChildren", plan.directChildren)),
            h(
              "dl",
              { className: "cb-delete-counts" },
              metric("deleteNodeCount", plan.nodeCount),
              metric("deleteSessionCount", plan.sessionCount),
              metric("deleteEdgeCount", plan.edgeCount),
              plan.missingSessionCount > 0 && metric("deleteMissingSessions", plan.missingSessionCount),
              plan.sharedSessionCount > 0 && metric("deleteSharedSessions", plan.sharedSessionCount),
              plan.rewiredEdgeCount > 0 && metric("deleteRewiredEdges", plan.rewiredEdgeCount)
            ),
            h("p", null, tr("deletePermanentHint"))
          ),
          !journal && loading && h("p", { role: "status" }, tr("deletePreviewLoading"))
        ),
        error && h("p", { className: "cb-drawer-error", role: "alert" }, error),
        h(
          "div",
          { className: "cb-confirm-actions" },
          button(tr(journal || unconfirmed || working || gone ? "close" : "cancel"), close, { ref: cancel }),
          !plan && !loading && !gone && button(tr("deleteRefreshPreview"), retryPreview),
          plan && !gone && button(
            tr(working ? "deletingNode" : journal || unconfirmed ? "resumeDeletion" : "confirmPermanentDelete"),
            confirm,
            {
              className: "cb-btn cb-delete-confirm",
              disabled: working || blocked2,
              "aria-busy": working || void 0,
              title: blocked2 && !working ? tr("operationUnavailable") : void 0
            }
          )
        )
      );
    }
    return function NodeDeletion() {
      const target = controller.useStore((s) => s.deleteTarget);
      const deletions = controller.useStore((s) => s.deletions);
      return h(
        React.Fragment,
        null,
        deletions.length > 0 && h(
          "div",
          { className: "cb-delete-notices" },
          deletions.map((plan) => h(
            "section",
            { key: plan.token, className: "cb-delete-pending", "aria-label": tr("deletePendingTitle") },
            h("span", null, tr("deletePendingFor").replace("{title}", () => plan.title)),
            button(tr("reviewDeletion"), () => controller.set({ deleteTarget: { cardId: plan.cardId, nodeId: plan.nodeId, title: plan.title } }))
          ))
        ),
        target && h(DeletionDialog, {
          key: target.cardId + "/" + target.nodeId,
          target,
          journal: deletions.find((plan) => plan.cardId === target.cardId && plan.nodeId === target.nodeId)
        })
      );
    };
  }

  // src/shared/release-version.js
  var RELEASE_PACKAGE = "dsh-cardbench";
  function installedRelease(bundles) {
    const row = bundles.find((item) => item.name === RELEASE_PACKAGE);
    if (row?.installed && row.availability === "profile" && typeof row.version === "string" && isReleaseVersion(row.version.split(/[+-]/, 1)[0])) return row;
  }
  function isLocalDirectory(bundle) {
    return /^(file|link):/i.test(bundle.source) && !/\.(tgz|tar\.gz)$/i.test(bundle.source);
  }
  function isReleaseVersion(value) {
    return typeof value === "string" && value.length <= 128 && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value);
  }
  function compareReleaseToInstalled(version, installed) {
    const [current] = installed.split("+");
    const [core] = current.split("-");
    const target = version.split(".");
    const from = core.split(".");
    for (let i = 0; i < 3; i++) {
      if (target[i] !== from[i]) return target[i].length - from[i].length || (target[i] > from[i] ? 1 : -1);
    }
    return current.includes("-") ? 1 : 0;
  }

  // src/client/views/version-manager.js
  function createVersionManager({ React, tr, readVersions, installVersion }) {
    const h = React.createElement;
    const Icon = createBoardIcon(React);
    const withVersion = (key, version) => tr(key).replace("{version}", () => version);
    return function VersionManager() {
      const dialog = React.useRef(null);
      const trigger = React.useRef(null);
      const closeButton = React.useRef(null);
      const packagePath = React.useRef(null);
      const reading = React.useRef(null);
      const installing = React.useRef(false);
      const titleId = React.useId();
      const [catalog, setCatalog] = React.useState(null);
      const [installed, setInstalled] = React.useState("");
      const [version, setVersion] = React.useState("");
      const [confirmed, setConfirmed] = React.useState(false);
      const [phase, setPhase] = React.useState("idle");
      const [error, setError] = React.useState("");
      const [receipt, setReceipt] = React.useState(null);
      React.useEffect(() => () => reading.current?.abort(), []);
      React.useEffect(() => {
        if (dialog.current?.open && receipt?.application === "manual") packagePath.current?.focus();
      }, [receipt]);
      async function load(refresh = false) {
        if (installing.current) return;
        reading.current?.abort();
        const request = new AbortController();
        reading.current = request;
        setPhase("loading");
        setConfirmed(false);
        setError("");
        if (refresh) setReceipt(null);
        try {
          const data = await readVersions({ signal: request.signal });
          if (request.signal.aborted) return;
          setCatalog(data);
          setInstalled(data.installedVersion);
          setReceipt((previous) => {
            if (previous?.application === "manual") {
              return data.localDirectory && previous.fromVersion === data.installedVersion && previous.fromSource === data.installedSource && data.releases.some((row) => row.version === previous.version && row.installable) ? previous : null;
            }
            return previous?.version === data.installedVersion ? previous : null;
          });
          setVersion((previous) => data.releases.some((row) => row.version === previous) ? previous : data.latestVersion || data.releases[0]?.version || "");
          setPhase("ready");
        } catch (failure) {
          if (request.signal.aborted) return;
          if (failure.installedVersion) setInstalled(failure.installedVersion);
          setReceipt(null);
          setCatalog(null);
          setVersion("");
          setError(failure.message || tr("errGeneric"));
          setPhase("readError");
        } finally {
          if (reading.current === request) reading.current = null;
        }
      }
      function open() {
        dialog.current.showModal();
        closeButton.current.focus();
        if (!installing.current) void load();
      }
      function closed() {
        reading.current?.abort();
        setConfirmed(false);
        trigger.current?.focus({ preventScroll: true });
      }
      const release = catalog?.releases.find((row) => row.version === version);
      const direction = release ? compareReleaseToInstalled(version, installed) : 0;
      const changing = phase === "installing";
      const downgrade = direction < 0;
      const linked = catalog?.localDirectory;
      const manual = receipt?.application === "manual";
      const sameVersion = direction === 0 && !linked;
      const actionLabel = linked ? "prepareRelease" : downgrade ? "switchVersion" : "upgradeVersion";
      const canInstall = phase === "ready" && release && release.installable !== false && !sameVersion && !manual && (linked || !downgrade || confirmed);
      async function install() {
        if (!canInstall || reading.current || installing.current) return;
        installing.current = true;
        setPhase("installing");
        setError("");
        setReceipt(null);
        try {
          const result = await installVersion(version, {
            expectedInstalledVersion: installed,
            expectedSource: catalog.installedSource,
            confirmDowngrade: downgrade && confirmed
          });
          if (result.application === "manual") {
            setReceipt({ ...result, fromVersion: installed, fromSource: catalog.installedSource });
          } else {
            setReceipt(result);
            setInstalled(result.version);
            setCatalog((previous) => ({ ...previous, installedSource: result.installedSource, localDirectory: false }));
          }
          setPhase("ready");
        } catch (failure) {
          setError(failure.message || tr("errGeneric"));
          setPhase("installError");
        } finally {
          setConfirmed(false);
          installing.current = false;
        }
      }
      return h(
        React.Fragment,
        null,
        h(
          "button",
          {
            ref: trigger,
            type: "button",
            className: "cb-tool-btn cb-version-trigger",
            "aria-haspopup": "dialog",
            "aria-label": tr("versionManager"),
            title: tr("versionManager"),
            onClick: open
          },
          h(Icon, { name: "versions" }),
          h("span", null, tr("versions"))
        ),
        h(
          "dialog",
          {
            ref: dialog,
            className: "cb-archive-dialog cb-version-dialog",
            "aria-labelledby": titleId,
            onClose: closed,
            onKeyDown: (event) => event.stopPropagation()
          },
          h(
            "header",
            null,
            h("h2", { id: titleId }, tr("versionManager")),
            h("button", {
              type: "button",
              ref: closeButton,
              className: "cb-icon-btn",
              "aria-label": tr("close"),
              title: tr("close"),
              onClick: () => dialog.current.close()
            }, "✕")
          ),
          installed && h(
            "dl",
            { className: "cb-version-facts" },
            h("div", null, h("dt", null, tr("installedVersion")), h("dd", null, installed)),
            catalog && h("div", null, h("dt", null, tr("latestRelease")), h("dd", null, catalog.latestVersion || tr("noReleases")))
          ),
          linked && h("p", null, tr("localDirectoryVersion")),
          catalog?.releases.length > 0 && h(
            "label",
            { className: "cb-version-select" },
            tr("chooseVersion"),
            h(
              "select",
              {
                value: version,
                disabled: changing || phase === "loading",
                onChange: (event) => {
                  setVersion(event.target.value);
                  setConfirmed(false);
                  setReceipt(null);
                }
              },
              catalog.releases.map((row) => h("option", { key: row.version, value: row.version }, row.version))
            )
          ),
          release?.installable === false && h("p", { role: "status" }, tr("missingVersionAsset")),
          downgrade && release.installable !== false && h(
            "div",
            { className: "cb-version-downgrade" },
            h("p", { id: titleId + "-compatibility" }, tr(version === "0.0.1" ? "downgradeV1Hint" : "downgradeHint")),
            ["0.0.1", "0.0.2", "0.0.3"].includes(version) && h("p", null, tr("oldVersionUpdates")),
            !linked && h("label", null, h("input", {
              type: "checkbox",
              checked: confirmed,
              "aria-describedby": titleId + "-compatibility",
              disabled: changing || phase !== "ready",
              onChange: (event) => setConfirmed(event.target.checked)
            }), withVersion("confirmDowngrade", version))
          ),
          h("div", { role: "status" }, phase === "loading" ? tr("loadingVersions") : changing ? withVersion(linked ? "preparingRelease" : "installingVersion", version) : receipt ? withVersion(manual ? "releasePrepared" : "versionInstalled", receipt.version) : ""),
          error && h("p", { role: "alert", className: "cb-note-error" }, tr(phase !== "installError" ? "readVersionsFailed" : linked ? "prepareReleaseFailed" : "installVersionFailed"), " ", error),
          manual && h(
            React.Fragment,
            null,
            h("p", { id: titleId + "-manual" }, tr("manualInstallSteps")),
            h(
              "label",
              { className: "cb-version-select" },
              tr("hostPackagePath"),
              h("input", {
                ref: packagePath,
                type: "text",
                readOnly: true,
                value: receipt.spec,
                dir: "ltr",
                "aria-describedby": titleId + "-manual",
                onFocus: (event) => event.currentTarget.select(),
                onClick: (event) => event.currentTarget.select()
              })
            )
          ),
          receipt && !manual && h("p", { className: "cb-version-activation" }, tr(receipt.application === "applied" ? "versionActivation" : "versionRestart")),
          h(
            "div",
            { className: "cb-confirm-actions" },
            h("button", {
              type: "button",
              className: "cb-btn",
              disabled: changing || phase === "loading",
              onClick: () => void load(true)
            }, tr("refreshVersions")),
            version && !manual && h(
              "button",
              { type: "button", className: "cb-btn cb-btn-primary", disabled: !canInstall, onClick: install },
              sameVersion ? tr("alreadyInstalled") : withVersion(actionLabel, version)
            )
          )
        )
      );
    };
  }

  // src/client/views/page.js
  function createBoardViews({ React, controller, tr, format, notes, Drawer, useArrangement, stylesheet, SplitResizer, versionActions }) {
    const h = React.createElement;
    const Icon = createBoardIcon(React);
    const FreeCanvas = createFreeCanvas({ React, tr, controller });
    const NodeDeletion = createNodeDeletionView({ React, controller, tr });
    const VersionManager = createVersionManager({ React, tr, ...versionActions });
    const {
      changeView,
      getSnapshot,
      set,
      useStore,
      load,
      focusComposer,
      findCard,
      openCard,
      openCanvas,
      closeDrawer,
      elements
    } = controller;
    const { groupLabel, relTime } = format;
    const { NoteCard, Composer, GroupPicker } = notes;
    const boardFields = [
      "cards",
      "threads",
      "view",
      "phase",
      "error",
      "boardStatus",
      "query",
      "openCardId",
      "canvasTarget",
      "revealedCardId",
      "outlineTarget",
      "operations",
      "archiveOperations",
      "archiveChecks",
      "deletions",
      "noteErrors",
      "groups",
      "groupFilter"
    ];
    let boardSnapshot;
    function selectBoard(state) {
      if (!boardSnapshot || boardFields.some((key) => state[key] !== boardSnapshot[key])) {
        boardSnapshot = Object.fromEntries(boardFields.map((key) => [key, state[key]]));
      }
      return boardSnapshot;
    }
    function EmptyState({ icon, message, action, onAction }) {
      return h(
        "div",
        { className: "cb-empty" },
        h("span", { className: "cb-empty-mark" }, h(Icon, { name: icon, size: 32 })),
        h("p", null, message),
        action && h("button", { type: "button", className: "cb-btn", onClick: onAction }, action)
      );
    }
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
          disabled: Boolean(toast.cardId && controller.isCardBusy(toast.cardId)),
          onClick: () => {
            const action = toast.action;
            set({ toast: null });
            void action?.();
          }
        }, toast.actionLabel) : null
      );
    }
    function WhiteboardPage() {
      const s = useStore(selectBoard);
      const panelRef = React.useRef(null);
      const searchRef = React.useRef(null);
      const canvasToolsId = React.useId();
      const [, setMinute] = React.useState(() => Math.floor(Date.now() / 6e4));
      React.useEffect(() => {
        const stop = globalThis.document ? watchBoard((options) => {
          setMinute(Math.floor(Date.now() / 6e4));
          return load(options);
        }) : void 0;
        if (!globalThis.document && getSnapshot().phase === "idle") void load();
        return () => {
          stop?.();
          controller.leavePage();
        };
      }, []);
      React.useEffect(() => {
        const panel = panelRef.current;
        const doc = panel?.ownerDocument;
        if (doc && doc.activeElement === doc.body) panel.focus({ preventScroll: true });
      }, []);
      function handlePanelKey(event) {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target;
        if (!event.currentTarget.contains(target)) return;
        const dialog = target.closest('dialog, [role="dialog"], [role="alertdialog"]');
        if (dialog && !dialog.classList.contains("cb-drawer")) return;
        if (target.tagName === "SELECT") return;
        const typing = target.matches("input,textarea") || target.isContentEditable;
        const drawerOpen = s.view !== "split" && s.openCardId !== null;
        if (event.key === "Escape" && (drawerOpen || typing)) {
          if (drawerOpen) closeDrawer();
          else event.currentTarget.focus({ preventScroll: true });
        } else if (!typing && !drawerOpen && event.key.toLowerCase() === "n" && s.boardStatus === "active") {
          focusComposer();
        } else if (!typing && !drawerOpen && event.key === "/") {
          searchRef.current?.focus();
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }
      const inArchive = s.boardStatus === "archived";
      const archiveLabel = tr(inArchive ? "backToBoard" : "archiveBox");
      const split = s.view === "split";
      const canvas = s.view === "canvas";
      const listed = React.useMemo(
        () => s.cards.filter((card) => card.status === s.boardStatus),
        [s.cards, s.boardStatus]
      );
      const query = s.query.trim().toLowerCase();
      const localeKey = tr("title");
      const searchText = React.useMemo(() => /* @__PURE__ */ new WeakMap(), [localeKey, s.groups]);
      const filtered = React.useMemo(() => s.groupFilter === ALL_GROUPS ? listed : listed.filter((card) => cardGroupId(card, s.groups) === s.groupFilter), [listed, s.groups, s.groupFilter]);
      function matchesQuery(card) {
        if (!query) return true;
        if (!searchText.has(card)) {
          const fields = [card.title, card.body, groupLabel(cardGroupId(card, s.groups), s.groups)];
          for (const block of card.blocks ?? []) fields.push(block.type, block.source?.provider, block.source?.label, block.source?.externalId);
          searchText.set(card, fields.join("\n").toLowerCase());
        }
        return searchText.get(card).includes(query);
      }
      const matches = React.useMemo(() => query ? filtered.filter(matchesQuery) : filtered, [filtered, query, searchText]);
      const arrangement = useArrangement(listed, matches, s.view);
      const visible = arrangement.orderedCards;
      const revealed = canvas && s.revealedCardId && !visible.some((card) => card.id === s.revealedCardId) ? listed.find((card) => card.id === s.revealedCardId) : null;
      const canvasCards = React.useMemo(() => revealed ? [...visible, revealed] : visible, [visible, revealed]);
      const revealCard = React.useCallback((cardId) => set({ revealedCardId: cardId }), []);
      const selected = visible.find((card) => card.id === s.openCardId) || visible[0];
      const selectedId = selected?.id ?? null;
      React.useEffect(() => {
        if (!split || selectedId === getSnapshot().openCardId) return;
        if (selectedId === null) closeDrawer();
        else openCard(selectedId);
      }, [split, selectedId, s.openCardId]);
      function openNode(node, addChild = false, canvasView = null) {
        openCard(node.cardId, { ...node, addChild }, canvasView);
      }
      function renderDrawer(card, inline) {
        if (!card) return null;
        const target = s.outlineTarget;
        return h(Drawer, {
          key: card.id,
          card,
          inline,
          onOpenCanvas: openCanvas,
          initialTarget: target?.cardId === card.id ? target : null,
          onTargetRead: () => {
            if (getSnapshot().outlineTarget === target) set({ outlineTarget: null });
          }
        });
      }
      function renderNote(card, options) {
        const groupId = cardGroupId(card, s.groups);
        return h(NoteCard, {
          groupId,
          groupName: groupLabel(groupId, s.groups),
          key: card.id,
          card,
          compact: split,
          canvas,
          current: split && card.id === selectedId,
          threads: controller.getNodesFor(card.id),
          error: s.noteErrors[card.id],
          busy: controller.isCardBusy(card.id),
          // Keep the focused grip mounted while its keyboard move is being saved.
          canMove: controller.mayWriteCard(card.id, "moveCard") || controller.cardOperation(card.id)?.verb === "moveCard",
          timeLabel: relTime(card.updatedAt),
          localeKey,
          ...options
        });
      }
      let body;
      if (s.phase === "error" && s.cards.length === 0) {
        body = null;
      } else if ((s.phase === "loading" || s.phase === "idle") && s.cards.length === 0) {
        body = h("div", { className: "cb-empty" }, tr("loading"));
      } else if (canvas && listed.length > 0) {
        body = h(
          React.Fragment,
          null,
          revealed && h(
            "div",
            { className: "cb-canvas-filter" },
            h("span", { role: "status" }, tr("canvasRevealedCard").replace("{title}", () => revealed.title)),
            h(
              "button",
              { type: "button", className: "cb-link", onClick: () => set({ revealedCardId: null, canvasTarget: null }) },
              tr("canvasBackToFilter")
            )
          ),
          !canvasCards.length && h(
            "div",
            { className: "cb-canvas-filter" },
            h("span", { role: "status" }, tr(query ? "noMatch" : "groupEmpty")),
            h("button", { type: "button", className: "cb-link", onClick: () => {
              controller.filterGroup(ALL_GROUPS);
              set({ query: "" });
            } }, tr("canvasClearFilter"))
          ),
          h(FreeCanvas, {
            key: s.boardStatus,
            toolsId: canvasToolsId,
            cards: s.cards,
            visible: canvasCards,
            renderNote,
            scope: s.boardStatus,
            target: s.canvasTarget,
            onRevealCard: revealCard,
            onOpenNode: openNode
          })
        );
      } else if (visible.length === 0 && query) {
        body = h(EmptyState, {
          icon: "search",
          message: tr("noMatch"),
          action: tr("clearSearch"),
          onAction: () => {
            set({ query: "" });
            searchRef.current?.focus();
          }
        });
      } else if (visible.length === 0 && s.groupFilter !== ALL_GROUPS) {
        body = h(EmptyState, {
          icon: "note",
          message: tr("groupEmpty"),
          action: tr("allGroups"),
          onAction: () => controller.filterGroup(ALL_GROUPS)
        });
      } else if (visible.length === 0) {
        body = inArchive ? h(EmptyState, { icon: "archive", message: tr("archiveEmpty") }) : h(EmptyState, { icon: "note", message: tr("empty"), action: tr("writeFirstNote"), onAction: focusComposer });
      } else if (split) {
        body = h(
          "div",
          { className: "cb-split" },
          renderDrawer(selected, true),
          h(SplitResizer, { label: tr("resizePanes"), controls: "cb-main-detail" }),
          h(
            "nav",
            { className: "cb-rail", "aria-label": tr("cards"), ...arrangement.listProps },
            visible.map((card) => renderNote(card))
          )
        );
      } else {
        body = h("div", { className: "cb-grid", ...arrangement.listProps }, visible.map((card) => renderNote(card)));
      }
      return h(
        "div",
        { className: "cb-root", ref: panelRef, tabIndex: -1, onKeyDown: handlePanelKey },
        h("style", null, stylesheet),
        h(
          "div",
          { className: "cb-topbar" },
          h(
            "div",
            { className: "cb-views", role: "group", "aria-label": tr("layout") },
            ["grid", "split", "canvas"].map((view) => h("button", {
              key: view,
              type: "button",
              className: "cb-view-btn",
              "aria-pressed": s.view === view,
              onClick: () => changeView(view)
            }, h(Icon, { name: view, size: 15 }), tr(view + "View")))
          ),
          h(
            "div",
            { className: "cb-tools" },
            h(VersionManager),
            h(
              "button",
              {
                type: "button",
                className: "cb-tool-btn cb-refresh",
                disabled: s.phase === "loading",
                title: tr("refreshBoard"),
                "aria-label": tr("refreshBoard"),
                onClick: () => void load()
              },
              h(Icon, { name: "refresh" })
            ),
            h(
              "button",
              {
                type: "button",
                className: "cb-tool-btn cb-archive-link",
                title: archiveLabel,
                "aria-label": archiveLabel,
                onClick: () => {
                  controller.changeBoardStatus(inArchive ? "active" : "archived");
                  if (elements.board) elements.board.scrollTop = 0;
                }
              },
              h(Icon, { name: inArchive ? "back" : "archive" }),
              h("span", null, archiveLabel)
            )
          )
        ),
        h(NodeDeletion),
        h(
          "header",
          { className: "cb-head" },
          h(
            "div",
            { className: "cb-heading" },
            h("h1", { className: "cb-title" }, tr(inArchive ? "archiveBox" : "title")),
            listed.length > 0 && h(
              "span",
              { className: "cb-count" },
              query || s.groupFilter !== ALL_GROUPS ? tr("matchedCount").replace("{n}", String(matches.length)).replace("{total}", String(listed.length)) : listed.length
            ),
            canvas && listed.length > 0 && h(
              "button",
              {
                type: "button",
                className: "cb-tool-btn cb-canvas-tools-toggle",
                "data-canvas-tools-toggle": "",
                popovertarget: canvasToolsId,
                title: tr("canvasTools"),
                "aria-label": tr("canvasTools")
              },
              h(Icon, { name: "settings", size: 16 }),
              tr("canvasTools")
            )
          ),
          h(GroupPicker, { mode: "filter", value: s.groupFilter, onChange: controller.filterGroup }),
          h("label", { className: "cb-search-box" }, h(Icon, { name: "search" }), h("input", {
            ref: searchRef,
            className: "cb-search",
            type: "search",
            value: s.query,
            placeholder: tr("search"),
            "aria-label": tr("search"),
            "aria-keyshortcuts": "/",
            onChange: (event) => set({ query: event.target.value })
          }), h("kbd", { className: "cb-shortcut", "aria-hidden": true }, "/"))
        ),
        h(
          "div",
          {
            id: "cb-board-content",
            role: "region",
            "aria-label": tr(inArchive ? "archiveBox" : s.view + "View"),
            className: split ? "cb-scroll cb-scroll-split" : canvas ? "cb-scroll cb-scroll-canvas" : "cb-scroll",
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
          { className: inArchive ? "cb-toast-host" : split ? "cb-dock cb-dock-split" : "cb-dock" },
          h(Toast),
          !inArchive && h(Composer)
        ),
        !split && s.openCardId !== null ? renderDrawer(findCard(s.openCardId), false) : null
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

  // src/client/views/turn-history.js
  var endReasons = /* @__PURE__ */ new Map([
    ["completed", "turnCompleted"],
    ["aborted", "turnAborted"],
    ["interrupted", "turnInterrupted"],
    ["blocked", "turnBlocked"],
    ["error", "turnFailed"],
    ["max-tokens", "turnMaxTokens"],
    ["forked", "turnForked"]
  ]);
  function createTurnHistoryView({ React, tr, controller }) {
    const h = React.createElement;
    function endStatus(reason) {
      if (reason === null) return tr("turnNotEnded");
      if (!reason || reason === "unknown") return tr("turnUnknown");
      const key = endReasons.get(reason);
      return key ? tr(key) : tr("turnOtherReason").replace("{reason}", () => reason);
    }
    function readError(error) {
      if (error?.status === 401) return tr("errAuth");
      switch (error?.code) {
        case "history_unavailable":
          return tr("turnUnavailable");
        case "session_missing":
          return tr("turnSessionMissing");
        case "not_found":
          return tr("turnNodeMissing");
        case "history_limit":
          return tr("turnLimit");
        case "history_invalid":
          return tr("turnInvalid");
        case "storage_unavailable":
          return tr("errStorage");
        default:
          return tr(error?.cause ? "errNetwork" : "turnReadError");
      }
    }
    function TurnText({ record }) {
      return h("p", { className: "cb-turn-text", "data-event-seq": record.seq }, record.text);
    }
    function HistoryResult({ data }) {
      if (data.state !== "turn") {
        const label = data.state === "unbound" ? "turnUnbound" : data.inherited ? "turnInheritedOnly" : "turnEmpty";
        return h("p", { className: "cb-turn-empty" }, tr(label));
      }
      const { turn } = data;
      return h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "cb-turn-meta" },
          h("strong", null, tr("turnNumber").replace("{n}", String(turn.number))),
          h("span", null, endStatus(turn.endReason))
        ),
        h(
          "div",
          { className: "cb-turn-records" },
          h("h4", null, tr("turnQuestion")),
          turn.questions.length ? turn.questions.map((record) => h(TurnText, { key: record.seq, record })) : h("p", { className: "cb-turn-empty" }, tr("turnNoQuestion")),
          h("h4", null, tr("turnAnswer")),
          turn.answer ? h(TurnText, { record: turn.answer }) : h("p", { className: "cb-turn-empty" }, tr("turnNoAnswer"))
        )
      );
    }
    return function TurnHistory({ cardId, nodeId, hasSession }) {
      const [view, setView] = React.useState(null);
      const current = React.useRef(null);
      React.useEffect(() => () => current.current?.abort(), []);
      function close() {
        current.current?.abort();
        current.current = null;
        setView(null);
      }
      async function read() {
        current.current?.abort();
        const request = new AbortController();
        current.current = request;
        setView({ phase: "loading" });
        try {
          const data = await controller.readLatestTurn(cardId, nodeId, request.signal);
          if (request.signal.aborted) return;
          setView({ phase: "ready", data });
        } catch (error) {
          if (!request.signal.aborted) setView({ phase: "error", message: readError(error) });
        }
      }
      const expanded = view !== null;
      const contentId = "cb-turn-history-" + nodeId;
      return h(
        "section",
        { className: "cb-turn-history", "aria-label": tr("turnLatest") },
        h(
          "header",
          null,
          h("h3", null, tr("turnLatest")),
          hasSession && h("button", {
            type: "button",
            className: "cb-link",
            "aria-expanded": expanded,
            "aria-controls": expanded ? contentId : void 0,
            onClick: expanded ? close : read
          }, tr(expanded ? "turnHide" : "turnShow"))
        ),
        !hasSession && h("p", { className: "cb-turn-empty" }, tr("turnUnbound")),
        expanded && h(
          "div",
          { className: "cb-turn-content", id: contentId },
          view.phase === "loading" && h("p", { role: "status", className: "cb-turn-empty" }, tr("turnLoading")),
          view.phase === "error" && h("p", { role: "alert", className: "cb-turn-error" }, view.message),
          view.phase === "ready" && h(HistoryResult, { data: view.data }),
          h(
            "button",
            { type: "button", className: "cb-btn", onClick: read },
            tr(view.phase === "error" ? "retry" : "turnRefresh")
          )
        )
      );
    };
  }

  // src/client/views/idea-tree.js
  function selectionKey(cardId) {
    return "dsh-cardbench.tree.selection.v1." + cardId;
  }
  function createIdeaTreeView({ React, tr, controller }) {
    const ThreadRecovery = createThreadRecovery({ React, tr });
    const h = React.createElement;
    const { useState, useMemo, useRef } = React;
    const TurnHistory = createTurnHistoryView({ React, tr, controller });
    function NodeForm({ chat, sourceTitle, sourceBlocked, busy, onSave, onCancel }) {
      const [text, setText] = useState("");
      function submit(event) {
        event.preventDefault();
        const value = text.trim();
        if (value && !busy && !sourceBlocked) void onSave(value);
      }
      return h(
        "form",
        { className: "cb-tree-form", onSubmit: submit },
        chat && h("p", { className: "cb-tree-context", role: "status" }, sourceBlocked ? tr(sourceBlocked) : sourceTitle ? tr("treeChatFrom").replace("{title}", () => sourceTitle) : tr("treeChatNew")),
        h(
          "label",
          null,
          tr(chat ? "treeFirstMessage" : "treeChildTitle"),
          h(chat ? "textarea" : "input", {
            autoFocus: true,
            value: text,
            disabled: busy,
            maxLength: chat ? MAX_MESSAGE : MAX_THREAD_TITLE,
            onChange: (event) => setText(event.target.value),
            onKeyDown: (event) => {
              if (event.nativeEvent?.isComposing) return;
              if (chat && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                submit(event);
              }
            }
          })
        ),
        h(
          "div",
          { className: "cb-tree-actions" },
          h(
            "button",
            { type: "submit", className: "cb-btn cb-btn-primary", disabled: busy || Boolean(sourceBlocked) || !text.trim() },
            tr(chat ? "treeSend" : "treeSaveChild")
          ),
          h("button", { type: "button", className: "cb-btn", disabled: busy, onClick: onCancel }, tr("cancel"))
        )
      );
    }
    function Tree({ card, threads, initialTarget, onTargetRead, onSelectNode, active = true }) {
      const archivedSessionIds = controller.useStore((s) => s.archivedSessionIds);
      controller.useStore(() => controller.cardOperation(card.id));
      controller.useStore((s) => s.deletions?.some((plan) => plan.cardId === card.id));
      const { root, nodes } = controller.getBoardTree(card, threads);
      const targetNode = initialTarget && nodes.get(initialTarget.nodeId);
      const [selectedId, setSelected] = useState(() => {
        if (initialTarget) return targetNode?.id ?? card.id;
        try {
          return window.sessionStorage.getItem(selectionKey(card.id)) || card.id;
        } catch {
          return card.id;
        }
      });
      const [collapsed, setCollapsed] = useState(() => /* @__PURE__ */ new Set());
      const [form, setForm] = useState(targetNode && initialTarget.addChild ? "child" : null);
      const [error, setError] = useState(() => initialTarget && !targetNode ? tr("deleteTargetGone") : "");
      const [operation, setOperation] = useState(null);
      const busy = operation !== null || !controller.mayWriteCard(card.id, "createNode");
      const lock = useRef(false);
      const attempt = useRef(null);
      const navigation = useRef(null);
      const keyboardTarget = useRef(initialTarget && !form ? selectedId : null);
      const formTrigger = useRef(null);
      const mounted = useRef(false);
      const visible = useRef(active);
      visible.current = active;
      React.useEffect(() => {
        mounted.current = true;
        if (initialTarget) {
          try {
            window.sessionStorage.setItem(selectionKey(card.id), selectedId);
          } catch {
          }
          onTargetRead?.();
        }
        return () => {
          mounted.current = false;
        };
      }, []);
      const selected = nodes.get(selectedId) || root;
      React.useLayoutEffect(() => {
        onSelectNode?.(selected.id);
      }, [selected.id, onSelectNode]);
      const currentNodeId = useRef(selected.id);
      currentNodeId.current = selected.id;
      const trail = nodePath(selected);
      const rows = useMemo(() => [...walkSubtree(root, collapsed)], [root, collapsed]);
      React.useEffect(() => {
        if (!active || keyboardTarget.current !== selected.id) return;
        const item = navigation.current?.querySelector('[data-node-id="' + CSS.escape(selected.id) + '"]');
        if (item) {
          keyboardTarget.current = null;
          item.focus();
        }
      }, [active, selected, rows]);
      const cardLocked = card.status !== "active" || Boolean(card.pendingAction);
      const archived = Boolean(selected.thread?.archivedAt);
      const pending = pendingThreadAction(selected.thread);
      const readOnly = cardLocked || archived || Boolean(pending);
      const hasSession = Boolean(selected.thread?.sessionId);
      const sessionArchived = archivedSessionIds?.has(selected.thread?.sessionId);
      const inputIsChat = form === "chat";
      let source = inputIsChat ? selected.parent : null;
      while (source && !source.thread?.sessionId) source = source.parent;
      function clearError() {
        setError("");
        if (visible.current && controller.getSnapshot().drawerError) controller.set({ drawerError: null });
      }
      function select(node, focus = false) {
        keyboardTarget.current = focus ? node.id : null;
        setSelected(node.id);
        try {
          window.sessionStorage.setItem(selectionKey(card.id), node.id);
        } catch {
        }
        setCollapsed((previous) => {
          if (previous.size === 0) return previous;
          const next = new Set(previous);
          for (let cursor = node.parent; cursor; cursor = cursor.parent) next.delete(cursor.id);
          return next.size === previous.size ? previous : next;
        });
        setForm(null);
        attempt.current = null;
        clearError();
      }
      function toggle(node) {
        if (!collapsed.has(node.id) && selected !== node && trail.includes(node)) select(node);
        setCollapsed((previous) => {
          const next = new Set(previous);
          if (next.has(node.id)) next.delete(node.id);
          else next.add(node.id);
          return next;
        });
      }
      function onTreeKey(event, index) {
        const node = rows[index];
        let target;
        switch (event.key) {
          case "ArrowUp":
            target = rows[Math.max(0, index - 1)];
            break;
          case "ArrowDown":
            target = rows[Math.min(rows.length - 1, index + 1)];
            break;
          case "Home":
            target = root;
            break;
          case "End":
            target = rows[rows.length - 1];
            break;
          case "ArrowLeft":
            if (node.children.length && !collapsed.has(node.id)) toggle(node);
            else target = node.parent;
            break;
          case "ArrowRight":
            if (node.children.length && collapsed.has(node.id)) toggle(node);
            else target = node.children[0];
            break;
          default:
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (target && target !== selected) select(target, true);
      }
      function editForm(next, trigger) {
        if (form === next || next && busy) return;
        if (trigger) formTrigger.current = trigger;
        else {
          const opener = formTrigger.current ?? navigation.current?.querySelector('[aria-selected="true"]');
          opener?.focus();
        }
        setForm(next);
        attempt.current = null;
        clearError();
      }
      function handleOutlineKey(event) {
        if (event.nativeEvent?.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === "Escape" && showForm) {
          event.preventDefault();
          event.stopPropagation();
          if (!busy) editForm(null);
        } else if (event.key.toLowerCase() === "n" || event.key === "/") {
          event.stopPropagation();
        }
      }
      async function run(action, name = "edit") {
        if (lock.current || controller.isCardBusy(card.id)) return;
        lock.current = true;
        setOperation({ name, nodeId: selected.id });
        clearError();
        try {
          return await action();
        } catch (failure) {
          if (mounted.current && currentNodeId.current === selected.id) setError(failure?.message || tr("errGeneric"));
        } finally {
          lock.current = false;
          if (mounted.current) setOperation(null);
        }
      }
      async function submit(value) {
        if (readOnly || lock.current) return;
        if (form === "child") {
          const created = await run(() => {
            if (attempt.current?.title !== value) {
              const id = newRequestId();
              attempt.current = { title: value, id };
            }
            return controller.createIdeaNode(card.id, selected.id, value, attempt.current.id);
          });
          if (created && mounted.current && currentNodeId.current === selected.id) select({ id: created.id, parent: selected }, visible.current);
        } else if (form === "chat" && !hasSession) {
          const sourceSession = source?.thread?.sessionId;
          if (sourceSession && controller.isSessionArchived(sourceSession)) return;
          await run(() => controller.chatWithNode(
            card.id,
            selected.id,
            value,
            () => mounted.current && visible.current && currentNodeId.current === selected.id
          ));
        }
      }
      function renderRow(node, index) {
        const active2 = node === selected;
        const branch = node.children.length > 0;
        const expanded = branch && !collapsed.has(node.id);
        const action = pendingThreadAction(node.thread);
        const archiveLabel = action ? tr(action === "archive" ? "nodeArchivePending" : "nodeRestorePending") : node.thread?.archivedAt ? tr("treeArchived") : archivedSessionIds?.has(node.thread?.sessionId) ? tr("nativeSessionArchived") : void 0;
        return h(
          "div",
          {
            key: node.id,
            role: "none",
            className: "cb-tree-row",
            "data-selected": active2 || void 0,
            style: { "--cb-tree-indent": Math.min(node.depth, 8) }
          },
          branch ? h(
            "button",
            {
              type: "button",
              className: "cb-tree-toggle",
              tabIndex: -1,
              onClick: () => toggle(node),
              "aria-label": tr(expanded ? "treeCollapse" : "treeExpand").replace("{title}", () => node.title)
            },
            h("span", { className: "cb-tree-chevron", "data-expanded": expanded || void 0, "aria-hidden": true })
          ) : h("span", { className: "cb-tree-leaf", "aria-hidden": true }),
          h(
            "button",
            {
              type: "button",
              role: "treeitem",
              className: "cb-tree-select",
              "data-node-id": node.id,
              "aria-label": node.title,
              "aria-description": archiveLabel,
              title: node.title,
              "aria-level": node.depth + 1,
              "aria-expanded": branch ? expanded : void 0,
              "aria-selected": active2,
              tabIndex: active2 ? 0 : -1,
              onClick: () => {
                if (!active2) select(node);
              },
              onKeyDown: (event) => onTreeKey(event, index)
            },
            h("span", { className: "cb-tree-row-title" }, node.title),
            archiveLabel ? h("span", { className: "cb-tree-tag" }, archiveLabel) : node.thread?.sessionId ? h("span", { className: "cb-tree-session-icon", title: tr("treeHasChat"), "aria-hidden": true }) : null
          )
        );
      }
      const showForm = !readOnly && (form === "child" || inputIsChat && !hasSession && !card.pendingDiscussion);
      const chatLabel = hasSession ? "treeResumeChat" : "treeStartChat";
      const sessionAction = sessionArchived ? "restoreNativeSession" : chatLabel;
      const opening = hasSession && !sessionArchived && !archived && !pending && card.status === "active";
      const restoring = operation?.name === "restore" && operation.nodeId === selected.id;
      const nodeBusy = (verb) => operation !== null || !controller.mayWriteCard(card.id, verb, void 0, selected.id);
      return h(
        "div",
        { className: "cb-idea-tree", onKeyDown: handleOutlineKey },
        h(
          "section",
          { className: "cb-tree-map" },
          h("h3", { className: "cb-tree-heading" }, tr("treeNodes")),
          h("div", { className: "cb-tree-rows", role: "tree", "aria-label": tr("treeView"), ref: navigation }, rows.map(renderRow))
        ),
        h(
          "section",
          { className: "cb-tree-detail", "aria-label": selected.title },
          h(
            "nav",
            { className: "cb-tree-path", "aria-label": tr("treePath") },
            trail.map((node, index) => h(
              React.Fragment,
              { key: node.id },
              index > 0 && h("span", { "aria-hidden": true }, "›"),
              node === selected ? h("span", { "aria-current": "page" }, node.title) : h("button", { type: "button", onClick: () => select(node) }, node.title)
            ))
          ),
          h(
            "div",
            { className: "cb-tree-meta" },
            tr(selected.kind === "root" ? "treeRoot" : selected.kind === "discussion" ? "treeDiscussion" : "treeChild"),
            !pending && (archived || card.status === "archived" || sessionArchived) && h(
              "span",
              { className: "cb-tree-tag", role: "status" },
              tr(archived || card.status === "archived" ? "treeArchived" : "nativeSessionArchived")
            )
          ),
          h("h3", { className: "cb-tree-node-title" }, selected.title),
          !cardLocked && pending && h(ThreadRecovery, {
            action: pending,
            busy: nodeBusy("archiveThread"),
            onArchive: () => run(() => controller.archiveThread(selected.thread)),
            onRestore: () => run(() => controller.restoreThread(selected.thread))
          }),
          h(
            "div",
            { className: "cb-tree-actions" },
            (!readOnly || opening) && h("button", {
              type: "button",
              className: "cb-btn cb-btn-primary",
              disabled: !opening && (sessionArchived ? nodeBusy("restoreNativeSession") : busy || Boolean(card.pendingDiscussion)),
              "aria-busy": restoring || void 0,
              onClick: (event) => {
                if (sessionArchived) void run(() => controller.restoreNativeSession(selected.thread), "restore");
                else if (hasSession) {
                  clearError();
                  controller.openSession(selected.thread.sessionId);
                } else editForm("chat", event.currentTarget);
              }
            }, tr(restoring ? "restoringNativeSession" : sessionAction)),
            !readOnly && h("button", { type: "button", className: "cb-btn", disabled: busy, onClick: (event) => editForm("child", event.currentTarget) }, tr("treeAddChild")),
            !cardLocked && !pending && selected.thread && h(
              "button",
              {
                type: "button",
                className: "cb-link",
                disabled: nodeBusy(archived ? "restoreThread" : "archiveThread"),
                onClick: () => run(() => archived ? controller.restoreThread(selected.thread) : controller.archiveThread(selected.thread))
              },
              tr(archived ? "treeRestoreNode" : hasSession ? "archiveNodeSession" : "treeArchiveNode")
            ),
            selected !== root && h("button", {
              type: "button",
              className: "cb-link cb-delete-trigger",
              disabled: !controller.mayWriteCard(card.id, "deleteNode") || Boolean(pending),
              "aria-haspopup": "dialog",
              onClick: () => controller.set({ deleteTarget: {
                cardId: card.id,
                nodeId: selected.id,
                title: selected.title,
                parentId: selected.parent?.id,
                path: trail.map((node) => node.title).join(" › ")
              } })
            }, tr("permanentDelete"))
          ),
          showForm && h(NodeForm, {
            key: selected.id + ":" + form,
            chat: inputIsChat,
            sourceTitle: source?.title,
            sourceBlocked: forkBlockReason(source?.thread, archivedSessionIds?.has(source?.thread?.sessionId)),
            busy,
            onSave: submit,
            onCancel: () => editForm(null)
          }),
          error && h("p", { className: "cb-drawer-error", role: "alert" }, error),
          active && h(TurnHistory, {
            key: selected.id + ":" + (selected.thread?.sessionId ?? ""),
            cardId: card.id,
            nodeId: selected.id,
            hasSession
          })
        )
      );
    }
    return React.memo(function IdeaTree(props) {
      return h("div", { className: "cb-outline" }, h(Tree, { ...props, key: props.card.id }));
    });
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
        let displayed = width;
        let frame = null;
        const percentageAt = (x) => boundedWidth(width + direction * (x - startX) * 100 / span);
        function preview(value) {
          if (value === displayed) return;
          displayed = value;
          parent.style.setProperty("--cb-primary-width", value + "%");
          bar.setAttribute("aria-valuenow", String(value));
          bar.setAttribute("aria-valuetext", value + "%");
        }
        function move(e) {
          if (e.pointerId !== pointerId) return;
          next = percentageAt(e.clientX);
          if (frame !== null) return;
          frame = win.requestAnimationFrame(() => {
            frame = null;
            preview(next);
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
          preview(width);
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
          preview(final);
          setWidth(final);
          if (final !== width) saveWidth(final);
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

  // src/client/version-actions.js
  var releaseErrors = {
    release_catalog_unavailable: "versionCatalogOffline",
    release_package_unavailable: "versionPackageMissing",
    release_integrity_failed: "versionIntegrity",
    release_cache_unavailable: "versionCache",
    release_manager_unavailable: "versionManagerUnavailable",
    release_install_busy: "versionBusy",
    release_install_changed: "versionChanged",
    release_install_review: "versionReview",
    release_receipt_unknown: "versionReceiptUnknown"
  };
  function createVersionActions(tr, getManager) {
    const { api } = createTransport(tr);
    function manager() {
      const service = getManager();
      if (!service) throw new Error(tr("versionManagerUnavailable"));
      return service;
    }
    async function readInstalled(service) {
      const result = await service.listBundles();
      if (!result.ok) throw new Error(result.error?.message || tr("versionManagerUnavailable"));
      const row = installedRelease(result.value);
      if (!row) throw new Error(tr("versionManagerUnavailable"));
      return row;
    }
    async function releaseRequest(path, options) {
      try {
        return await api(path, { cache: "no-store", ...options });
      } catch (error) {
        if (error.code === "release_package_unavailable" && error.status === 502) error.message = tr("versionDownloadOffline");
        else if (Object.hasOwn(releaseErrors, error.code)) error.message = tr(releaseErrors[error.code]);
        throw error;
      }
    }
    async function readVersions({ signal } = {}) {
      const installed = await readInstalled(manager());
      signal?.throwIfAborted();
      try {
        const catalog = await releaseRequest(ROUTES.releaseVersions, { signal });
        if (!Array.isArray(catalog?.releases) || !catalog.releases.every((row) => isReleaseVersion(row?.version) && typeof row.installable === "boolean")) {
          throw new Error(tr("errIncompleteResponse"));
        }
        return {
          ...catalog,
          installedVersion: installed.version,
          installedSource: installed.source,
          localDirectory: isLocalDirectory(installed)
        };
      } catch (error) {
        if (!signal?.aborted) error.installedVersion = installed.version;
        throw error;
      }
    }
    function post(path, body, signal) {
      return releaseRequest(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal
      });
    }
    async function installVersion(version, options = {}) {
      if (!isReleaseVersion(version)) throw new Error(tr("versionPackageMissing"));
      const { expectedInstalledVersion, confirmDowngrade = false, signal } = options;
      const service = manager();
      const installed = await readInstalled(service);
      signal?.throwIfAborted();
      if (installed.version !== expectedInstalledVersion || Object.hasOwn(options, "expectedSource") && installed.source !== options.expectedSource) {
        throw new Error(tr("versionChanged"));
      }
      if (isLocalDirectory(installed)) {
        const prepared = await post(ROUTES.releasePackage, { version }, signal);
        if (prepared?.version !== version || typeof prepared.spec !== "string" || !prepared.spec) {
          throw new Error(tr("errIncompleteResponse"));
        }
        const current = await readInstalled(service);
        if (current.version !== installed.version || current.source !== installed.source) throw new Error(tr("versionChanged"));
        signal?.throwIfAborted();
        return { version, application: "manual", spec: prepared.spec };
      }
      const direction = compareReleaseToInstalled(version, installed.version);
      if (!direction || direction < 0 && !confirmDowngrade) throw new Error(tr("versionReview"));
      const requestId = newRequestId();
      let result;
      try {
        result = await post(ROUTES.releaseInstall, {
          version,
          expectedInstalledVersion,
          expectedSource: installed.source,
          confirmDowngrade,
          requestId
        }, signal);
      } catch (error) {
        if (error.code && error.code !== "release_receipt_unknown" || error.status && error.status < 500) throw error;
        try {
          const reply = await service.waitForInstall(requestId);
          if (reply?.ok) result = reply.value;
        } catch {
        }
        if (!result) throw new Error(tr("versionReceiptUnknown"));
      }
      if (!result?.application) throw new Error(tr("versionReceiptUnknown"));
      if (result.application !== "applied" && result.application !== "restart-required") {
        const detail = result?.reason || result?.error?.code || result?.packageResult?.kind || result?.application;
        throw new Error([tr("versionNativeFailure"), detail].filter(Boolean).join(" "));
      }
      if (result.bundle !== RELEASE_PACKAGE || result.version !== version) throw new Error(tr("versionReceiptUnknown"));
      let observed;
      try {
        observed = await readInstalled(service);
      } catch {
      }
      if (observed && observed.version !== version && !(result.application === "restart-required" && observed.version === installed.version)) {
        throw new Error(tr("versionChanged"));
      }
      return { version, application: result.application, installedSource: observed?.version === version ? observed.source : void 0 };
    }
    return { readVersions, installVersion };
  }

  // src/client/labels.js
  var labels = {
    zh: {
      versions: "版本",
      versionManager: "版本管理",
      installedVersion: "已安装版本",
      latestRelease: "最新正式版",
      chooseVersion: "选择版本",
      refreshVersions: "刷新版本",
      loadingVersions: "正在获取正式版本…",
      noReleases: "暂无正式版",
      alreadyInstalled: "已安装",
      upgradeVersion: "升级到 {version}",
      switchVersion: "切换到 {version}",
      prepareRelease: "准备正式包 {version}",
      downgradeHint: "旧版本可能无法读取现有白板数据。切换前请先备份。",
      downgradeV1Hint: "0.0.1 使用第 1 版存储格式，无法直接读取当前的第 5 版数据。请先备份白板和会话数据。",
      oldVersionUpdates: "切换后，如需再升级，请从 DSH 插件页安装新版。",
      localDirectoryVersion: "当前配置使用本地开发链接。准备所选正式包后，可在 DSH 插件页用它替换开发链接。源码目录会保留。",
      preparingRelease: "正在准备并校验 {version} 的安装包…",
      releasePrepared: "{version} 的安装包已校验，等待手动安装。",
      hostPackagePath: "DSH 主机上的安装包路径",
      manualInstallSteps: "先复制下方路径，再到 DSH 插件页解除当前开发链接。然后在同一页用复制的路径安装正式包。",
      prepareReleaseFailed: "未能准备安装包。请刷新版本列表后重试。",
      missingVersionAsset: "此版本缺少可校验的安装包，请选择其他版本。",
      confirmDowngrade: "我确认降级到 {version}",
      installingVersion: "正在安装 {version}…",
      versionInstalled: "已安装 {version}。",
      versionActivation: "请刷新页面，载入已安装版本的白板。",
      versionRestart: "请重启当前 DSH 实例，再打开白板以启用此版本。",
      readVersionsFailed: "无法获取版本列表。",
      installVersionFailed: "请刷新版本列表核对安装结果，再决定是否重试。",
      permanentDelete: "永久删除",
      confirmPermanentDelete: "确认永久删除",
      deletingNode: "正在删除…",
      deleteNodeQuestion: "永久删除「{title}」？",
      deleteScope: "删除范围",
      deleteOnlyNode: "只删除当前节点",
      deleteWholeSubtree: "删除整个子树",
      deletePromoteCards: "{n} 个直接子节点将分别成为独立卡片，各自保留其后代。",
      deletePromoteChildren: "{n} 个直接子节点将移到当前节点的上一级，各自保留其后代。",
      deleteSubtreeEffect: "将删除当前节点和它的所有后代。",
      deleteCardContent: "这张卡片的正文和数据块也会删除。",
      deleteNodeCount: "删除的节点",
      deleteSessionCount: "删除的独占 DSH 会话",
      deleteEdgeCount: "删除的关联",
      deleteSharedSessions: "保留的共享 DSH 会话",
      deleteRewiredEdges: "随节点迁移的关联",
      deleteMissingSessions: "清理的失效会话绑定",
      deletePermanentHint: "删除后无法撤销或从归档箱恢复。工作区和共享项目文件会保留。",
      deleteScopeChanged: "内容或关联已变化。请核对更新后的范围，再确认删除。",
      deletePendingScopeChanged: "上次确认后数据已变化。已经删除的记录无法找回。请核对剩余影响，再确认删除。",
      deleteTargetGone: "该节点已不存在。",
      deletePreviewLoading: "正在核对删除范围…",
      deleteRefreshPreview: "重新核对范围",
      deleteBlocked: "请先处理未完成的操作，再重新核对范围。",
      deleteSessionBusy: "DSH 仍在使用会话。请等任务结束后重试；若会话一直被占用，请重启 DSH 后继续。",
      deleteSessionUnsupported: "DSH 无法确认会话的身份或安全删除其存储文件。请核对会话及项目路径后重试。",
      deletePendingTitle: "未完成的删除",
      deletePendingFor: "「{title}」的永久删除尚未完成。",
      deleteResumeHint: "上次确认的删除尚未完成。继续会处理同一范围内的剩余记录。",
      deleteLostReply: "尚未收到完整结果。继续会按上次确认的范围重试；已完成的删除只会返回结果。",
      deleteUnfinished: "删除尚未完成。若会话正在使用，请等它空闲后继续。",
      resumeDeletion: "继续永久删除",
      reviewDeletion: "查看删除进度",
      nodeDeleted: "已永久删除「{title}」",
      netAlreadyRemoved: "这条关联已被解除。",
      netUndoExpired: "这条关联已再次更改，先前的撤销已失效。",
      cardOverview: "卡片概览",
      treeOutline: "节点大纲",
      treeNetwork: "关系图",
      netLinks: "关联列表",
      netOpen: "打开节点",
      netHint: "先点起点，再点终点，也可从起点拖到终点。右键连线可解除。",
      netEmpty: "还没有关联",
      netExists: "这条关联已存在。",
      netChangedElsewhere: "关联已在其他窗口更改。请核对当前连线，再选择端点。",
      netAdded: "已关联",
      netRemoved: "已解除关联",
      netRemove: "解除关联",
      netChoosePort: "选择要连接的节点",
      netMissedPort: "未连接。请松手到节点右侧圆点，或依次点两个圆点。",
      netStartPort: "选择为起点",
      netEndPort: "连接到此终点",
      netSourcePort: "起点",
      netTarget: "终点",
      netDirection: "从「{from}」指向「{to}」",
      netChooseLink: "选择要解除的关联",
      netMode: "新建关联",
      netDirected: "有向",
      netUndirected: "无向",
      netUpdateHost: "当前插件主机使用旧版关联格式。更新并重新启用 Cardbench 后即可编辑连线。",
      netUndirectedHint: "依次选择两个端点，或拖动端口建立无向关联。右键连线可解除。",
      netUndirectedPair: "「{from}」与「{to}」的无向关联",
      netHiddenUndirected: "无向 {n}",
      netBothPair: "「{from}」与「{to}」的双向关联",
      netEndpoint: "端点",
      netChooseEndpoint: "选择端点",
      netOtherEndpoint: "连接此端点",
      netUndirectedLinking: "已选「{title}」，请选择另一个端点。右键或 Esc 可取消。",
      netTypeConflictDirected: "这两个端点已有无向关联。请先解除，再建立有向关联。",
      netTypeConflictUndirected: "这两个端点已有有向关联。请先解除所有方向，再建立无向关联。",
      netLinking: "起点为「{title}」，请选择终点。右键或 Esc 可取消。",
      netHiddenIn: "入 {n}",
      netHiddenOut: "出 {n}",
      netHiddenInside: "内部 {n}",
      netMoveTitle: "拖动卡名或按方向键移动卡片",
      allGroups: "全部分组",
      ungrouped: "未分组",
      chooseGroup: "选择分组",
      filterGroups: "筛选分组",
      manageGroups: "管理分组",
      newGroup: "＋ 新建分组",
      createGroup: "创建",
      groupName: "分组名称",
      renameGroup: "编辑分组",
      editGroupName: "编辑分组 {name}",
      backToGroups: "返回",
      deleteGroup: "删除分组",
      confirmDeleteGroup: "确认删除",
      groupNameTaken: "这个分组名称已被使用。",
      groupUnavailable: "分组已删除，请重新选择。",
      deleteGroupImpact: "「{name}」有 {active} 张在板卡片、{archived} 张归档卡片。删除后均归入「未分组」，归档状态保留。",
      postedOtherGroup: "便签已贴到所选分组。",
      showGroup: "查看该组",
      groupEmpty: "此分组中还没有卡片。",
      errIncompleteResponse: "DSH 回执不完整，请重试原操作。",
      refreshBoard: "刷新白板",
      pendingDiscussion: "有一次未完成的开聊",
      checkFork: "DSH 尚未确认分叉结果。请在原生会话列表中核对是否已有新分支，再结束本次尝试。",
      promptRejected: "会话已保存，DSH 未接收首句。可以重试投递，或结束尝试后从原会话继续。",
      continuePending: "可以恢复上一次操作，继续建立关联或投递已保存的首句。结束尝试会保留已知的会话。",
      resumeAttempt: "恢复开聊",
      dismissAttempt: "结束本次尝试",
      confirmDismiss: "确认结束尝试",
      discussionRecovered: "会话已关联",
      panel: "白板",
      title: "便签",
      boardTab: "白板",
      ideaTreeTab: "节点",
      tabViews: "工作台视图",
      openCanvas: "在画布中定位",
      treeEmpty: "暂无可显示的活动卡片",
      treeView: "节点树",
      treeNodes: "节点",
      treePath: "节点路径",
      treeRoot: "根节点",
      treeChild: "子节点",
      treeDiscussion: "讨论",
      treeArchived: "已归档",
      nativeSessionArchived: "会话已归档",
      restoreNativeSession: "恢复会话",
      restoringNativeSession: "正在恢复会话…",
      nativeRestoreUnavailable: "请确认卡片和节点仍处于活动状态，刷新白板后重试。",
      nativeRestoreFailed: "会话恢复失败。请检查归档状态后重试。",
      forkSourceArchived: "来源会话已归档。恢复该会话后即可分叉。",
      treeHasChat: "已关联会话",
      treeCollapse: "收起「{title}」",
      treeExpand: "展开「{title}」",
      treeStartChat: "开始讨论",
      treeResumeChat: "继续讨论",
      treeAddChild: "新增子节点",
      treeChildTitle: "子节点名称",
      treeSaveChild: "保存子节点",
      treeFirstMessage: "第一条消息",
      treeChatFrom: "从「{title}」的会话分叉，首条消息会附上当前节点路径。",
      treeChatNew: "在这张卡片的工作区开始新会话，首条消息会附上当前节点路径。",
      treeSend: "发送并打开会话",
      treeArchiveNode: "归档节点",
      archiveNodeSession: "归档此节点和会话",
      treeRestoreNode: "恢复节点",
      nodeArchivePending: "节点归档未完成",
      nodeRestorePending: "节点恢复未完成",
      finishNodeArchive: "完成归档",
      finishNodeRestore: "完成恢复",
      cancelNodeArchive: "撤销归档",
      cancelNodeRestore: "撤销恢复",
      forkSourcePending: "请先在来源节点完成或撤销上次操作，再分叉。",
      nodeChanged: "这个节点已在其他窗口更改。请根据当前状态重新选择操作。",
      turnLatest: "最近一轮",
      turnShow: "查看原文",
      turnHide: "收起原文",
      turnRefresh: "刷新原文",
      turnLoading: "正在读取原文…",
      turnUnavailable: "会话历史暂时无法读取，请重试。",
      turnSessionMissing: "DSH 中找不到此节点关联的会话。",
      turnNodeMissing: "找不到这张卡片或节点。",
      turnReadError: "读取会话原文失败，请重试。",
      turnLimit: "本轮超出单次读取范围，可在 DSH 原会话中查看。",
      turnInvalid: "轮次记录不完整，暂时无法显示原文。",
      turnUnbound: "此节点尚未开始讨论。",
      turnEmpty: "会话中还没有轮次记录。",
      turnNumber: "第 {n} 轮",
      turnQuestion: "发送给 Agent 的用户消息原文",
      turnAnswer: "Agent 已提交的回复",
      turnNoQuestion: "本轮没有可显示的用户文本。",
      turnNoAnswer: "本轮没有已提交的文本回复。",
      turnCompleted: "已完成",
      turnAborted: "已取消",
      turnInterrupted: "已中断",
      turnBlocked: "受阻结束",
      turnFailed: "出错结束",
      turnMaxTokens: "达到输出上限",
      turnForked: "于分叉处结束",
      turnNotEnded: "尚无结束记录",
      turnUnknown: "结束原因未知",
      turnOtherReason: "其他结束原因（{reason}）",
      turnInheritedOnly: "此会话继承了上级历史，尚无本节点自己的轮次。",
      layout: "白板布局",
      childCount: "{n} 个子节点",
      backToCanvas: "返回画布",
      resizePanes: "调整主窗宽度",
      gridView: "网格",
      canvasView: "画布",
      canvasTools: "画布工具",
      canvasSelectionLinks: "只看所选节点的关联",
      canvasSelectNode: "选择「{title}」",
      canvasFind: "查找卡片或节点",
      canvasFindByName: "按名称查找",
      canvasMoreNodes: "显示更多节点",
      canvasCrossLinks: "跨卡关联",
      canvasFocusBranch: "聚焦「{title}」",
      canvasHiddenLinks: "{n} 条隐藏关联",
      canvasReturn: "返回画布",
      canvasMove: "移动「{title}」。拖动手柄、按方向键，或先点手柄再点落点。",
      canvasPlace: "点选卡片的落点，或按 Esc 取消。",
      canvasFit: "适应画布",
      canvasZoomIn: "放大",
      canvasZoomOut: "缩小",
      canvasResetZoom: "还原关系图视野（100%）",
      canvasConflict: "其他窗口已移动这张卡片。已显示最新位置，可再次移动。",
      splitView: "并排",
      cards: "便签列表",
      moveCard: "移动「{title}」。拖动或按方向键，Home / End 移至首尾。",
      archiveBox: "归档箱",
      archiveEmpty: "归档箱里还没有便签。",
      backToBoard: "返回白板",
      archiveNoteQuestion: "归档「{title}」？",
      archiveNoteHint: "便签将移入归档箱，可随时恢复。",
      archiveNoteSessionsHint: "便签和关联的 DSH 会话将一起归档。可从归档箱恢复本次归档的内容。",
      confirmArchiveNote: "确认归档",
      retryArchive: "重试归档",
      retryRestore: "重试恢复",
      syncPending: "会话同步尚未完成。",
      operationUnavailable: "此操作目前不可用，请核对这张卡的状态。",
      cardWriting: "正在保存这张卡的更改…",
      cardArchiving: "正在归档这张卡…",
      cardRestoring: "正在恢复这张卡…",
      nodeArchiving: "正在归档这张卡上的节点…",
      nodeRestoring: "正在恢复这张卡上的节点…",
      checkingArchive: "正在核对操作结果…",
      checkArchiveAgain: "再次核对",
      retryArchiveRequest: "重试此操作",
      checkRunning: "宿主仍在处理此操作。",
      checkPending: "操作尚未完成，可以继续。",
      checkUnchanged: "尚未看到状态变化。",
      checkChanged: "状态已有其他变更，请核对后再操作。",
      checkMissing: "目标记录已移除。",
      checkUnknown: "暂时无法确认操作结果。",
      networkWriteBlocked: "此端点暂不可连接或解除。可以继续查看节点。",
      networkReadOnly: "只读",
      syncFailed: "部分会话未能同步，可重试。",
      sessionRunning: "会话还有工作在运行。等工作结束后重试。",
      placeholder: "写一张便签…",
      composerKeys: "Enter 贴上 · Shift+Enter 换行",
      composerTitleLimit: "标题最多 {n} 个字符，请缩短第一行再贴。",
      composerBodyLimit: "正文最多 {n} 个字符，请缩短正文再贴。",
      composerAlreadyDeleted: "这张便签已被永久删除。要重新贴一张，请清空输入框，再输入内容。",
      renameConflict: "另一处已改名为「{title}」。再次保存可使用你输入的名称。",
      search: "搜索便签",
      kindHint: "类型",
      "kind.idea": "想法",
      "kind.reminder": "提醒",
      "kind.reference": "参考",
      stick: "贴上",
      empty: "白板还空着",
      writeFirstNote: "写下第一张便签",
      clearSearch: "清除搜索",
      noMatch: "没有匹配的便签",
      loading: "正在读取白板…",
      retry: "重试",
      editDescription: "编辑描述",
      editTitle: "编辑标题",
      cardTitle: "标题",
      description: "描述",
      emptyDescription: "暂无描述",
      more: "更多",
      save: "保存",
      cancel: "取消",
      undo: "撤销",
      matchedCount: "匹配 {n} / {total}",
      toastArchived: "便签已移入归档箱",
      toastRestored: "便签已贴回",
      errNetwork: "连不上宿主，请确认 DSH 还在运行",
      errAuth: "登录态已失效：请用启动时打印的新 URL 重新打开",
      errStorage: "白板存储不可用：数据文件可能损坏，已停止写入",
      errStale: "这张便签刚被别处改过，已换成最新版本，请再操作一次",
      errGeneric: "操作失败",
      canvasRevealedCard: "临时显示筛选外的卡片「{title}」",
      canvasBackToFilter: "返回筛选结果",
      canvasClearFilter: "清除筛选",
      versionCatalogOffline: "无法读取项目的正式发布记录。请检查 DSH 主机到 GitHub 的连接后重试。",
      versionPackageMissing: "所选版本没有可验证的正式安装包。请刷新版本列表。",
      versionDownloadOffline: "下载失败。请检查 DSH 主机到镜像和 GitHub 发布附件的连接后重试。",
      versionIntegrity: "安装包的 SHA-256 与正式附件不符，已停止安装。",
      versionCache: "DSH 无法保存安装包。请检查主机缓存目录的权限和磁盘空间。",
      versionManagerUnavailable: "当前连接无法管理此 profile 的 Cardbench 安装。请在 DSH 插件页核对安装和权限。",
      versionChanged: "安装来源或版本已经改变。请刷新后重新选择。",
      versionReview: "请重新核对所选版本；切换到旧版需要确认。",
      versionReceiptUnknown: "未能确认安装结果。请在 DSH 插件页核对已安装版本后再试。",
      versionNativeFailure: "DSH 未能完成安装。可在插件页查看详情。",
      versionBusy: "另一个版本安装正在进行。请等它完成后刷新。",
      errBoardFormat: "收到的白板数据不完整，请重试。",
      justNow: "刚刚",
      minutesAgo: "{n} 分钟前",
      hoursAgo: "{n} 小时前",
      daysAgo: "{n} 天前",
      close: "关闭",
      projectPath: "项目路径",
      openProject: "打开项目会话",
      projectNoSession: "没有可打开的会话。请新建讨论或恢复已归档的会话。",
      discussions: "讨论",
      showArchived: "显示已归档（{n}）",
      hideArchived: "收起已归档",
      archiveThread: "归档讨论",
      archive: "归档",
      restore: "恢复",
      openDiscussion: "打开讨论",
      discussLabel: "新讨论",
      discussPlaceholder: "想和 Agent 聊什么？",
      discussKeys: "Enter 发送，Shift+Enter 换行",
      discussHintUpgrade: "首次讨论会创建项目目录和工作区。",
      startDiscussion: "开始讨论",
      starting: "正在打开…",
      toastThreadArchived: "已归档一条讨论",
      toastDraftArchived: "已归档草稿节点",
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
      versions: "Versions",
      versionManager: "Version manager",
      installedVersion: "Installed version",
      latestRelease: "Latest stable release",
      chooseVersion: "Select version",
      refreshVersions: "Refresh versions",
      loadingVersions: "Checking stable releases…",
      noReleases: "No stable releases",
      alreadyInstalled: "Installed",
      upgradeVersion: "Upgrade to {version}",
      switchVersion: "Switch to {version}",
      prepareRelease: "Prepare release {version}",
      downgradeHint: "Older versions may be unable to read existing board data. Back it up before switching.",
      downgradeV1Hint: "Version 0.0.1 uses storage format 1 and cannot directly read the current format 5 data. Back up your board and sessions first.",
      oldVersionUpdates: "After switching, install future updates from the DSH Plugins page.",
      localDirectoryVersion: "This profile uses a local development link. Prepare a release package here, then replace the link on the DSH Plugins page. Your source directory is kept.",
      preparingRelease: "Preparing and verifying the package for {version}…",
      releasePrepared: "Package {version} is verified and ready for manual installation.",
      hostPackagePath: "Package path on the DSH host",
      manualInstallSteps: "Copy the path below first. Then open DSH Plugins, remove the current development link, and install the release from the copied path on that page.",
      prepareReleaseFailed: "Could not prepare the package. Refresh the release list and try again.",
      missingVersionAsset: "This release has no verifiable install package. Choose another version.",
      confirmDowngrade: "I confirm the downgrade to {version}",
      installingVersion: "Installing {version}…",
      versionInstalled: "Installed {version}.",
      versionActivation: "Refresh the page to load the installed version of the board.",
      versionRestart: "Restart this DSH instance, then open the board to use this version.",
      readVersionsFailed: "Could not load the release list.",
      installVersionFailed: "Refresh the release list to check the installation before retrying.",
      permanentDelete: "Delete permanently",
      confirmPermanentDelete: "Confirm permanent deletion",
      deletingNode: "Deleting…",
      deleteNodeQuestion: "Permanently delete “{title}”?",
      deleteScope: "Deletion scope",
      deleteOnlyNode: "Delete only this node",
      deleteWholeSubtree: "Delete the entire subtree",
      deletePromoteCards: "Each of the {n} direct children will become a separate card and keep its descendants.",
      deletePromoteChildren: "The {n} direct children will move up one level and keep their descendants.",
      deleteSubtreeEffect: "This will delete the selected node and every descendant.",
      deleteCardContent: "This also deletes the card body and its data blocks.",
      deleteNodeCount: "Nodes to delete",
      deleteSessionCount: "Exclusively linked DSH sessions to delete",
      deleteEdgeCount: "Connections to delete",
      deleteSharedSessions: "Shared DSH sessions to keep",
      deleteRewiredEdges: "Connections to move with surviving nodes",
      deleteMissingSessions: "Links to missing sessions to clear",
      deletePermanentHint: "This cannot be undone or recovered from the archive. The workspace and shared project files are kept.",
      deleteScopeChanged: "The contents or connections changed. Review the updated scope before confirming.",
      deletePendingScopeChanged: "The data changed after confirmation. Earlier removals cannot be undone. Review the remaining impact before confirming.",
      deleteTargetGone: "The node no longer exists.",
      deletePreviewLoading: "Checking what will be deleted…",
      deleteRefreshPreview: "Refresh deletion preview",
      deleteBlocked: "Resolve the unfinished operation, then check the scope again.",
      deleteSessionBusy: "DSH is still using the session. Wait for its work to finish. If it stays open, restart DSH before retrying.",
      deleteSessionUnsupported: "DSH could not verify the session or safely remove its stored files. Check the session and project path before retrying.",
      deletePendingTitle: "Unfinished deletion",
      deletePendingFor: "Permanent deletion of “{title}” is unfinished.",
      deleteResumeHint: "The previous deletion is unfinished. Continue to process the remaining records in the confirmed scope.",
      deleteLostReply: "The result could not be confirmed. Continue to retry the same deletion or retrieve its result if it already finished.",
      deleteUnfinished: "Deletion is unfinished. If a session is in use, wait for it to become idle before continuing.",
      resumeDeletion: "Continue permanent deletion",
      reviewDeletion: "Review deletion progress",
      nodeDeleted: "Permanently deleted “{title}”",
      netAlreadyRemoved: "This connection was already removed.",
      netUndoExpired: "The connection changed again. The earlier removal can no longer be undone.",
      cardOverview: "Card overview",
      treeOutline: "Node outline",
      treeNetwork: "Network",
      netLinks: "Connections",
      netOpen: "Open node",
      netHint: "Choose the source, then the target, or drag between them. Right-click a line to disconnect it.",
      netEmpty: "No connections yet",
      netExists: "This connection already exists.",
      netChangedElsewhere: "This connection changed in another window. Check the current links before choosing the endpoints again.",
      netAdded: "Connected",
      netRemoved: "Connection removed",
      netRemove: "Disconnect",
      netChoosePort: "Choose a connection endpoint",
      netMissedPort: "No connection made. Release on a node’s right-hand dot, or tap two dots in order.",
      netStartPort: "Choose as source",
      netEndPort: "Connect to this target",
      netSourcePort: "Source",
      netTarget: "Target",
      netDirection: "From “{from}” to “{to}”",
      netChooseLink: "Choose a connection to remove",
      netMode: "New connection",
      netDirected: "Directed",
      netUndirected: "Undirected",
      netUpdateHost: "The plugin host uses an older connection format. Update and re-enable Cardbench to edit connections.",
      netUndirectedHint: "Choose two endpoints or drag between their ports to connect them. Right-click a line to disconnect it.",
      netUndirectedPair: "Undirected connection between “{from}” and “{to}”",
      netHiddenUndirected: "{n} undirected",
      netBothPair: "Two-way connection between “{from}” and “{to}”",
      netEndpoint: "Endpoint",
      netChooseEndpoint: "Choose an endpoint",
      netOtherEndpoint: "Connect this endpoint",
      netUndirectedLinking: "Selected “{title}”. Choose another endpoint, or right-click or press Esc to cancel.",
      netTypeConflictDirected: "These endpoints have an undirected connection. Remove it before adding a direction.",
      netTypeConflictUndirected: "These endpoints have a directed connection. Remove each direction before adding an undirected connection.",
      netLinking: "Source is “{title}”. Choose a target, or right-click or press Esc to cancel.",
      netHiddenIn: "{n} in",
      netHiddenOut: "{n} out",
      netHiddenInside: "{n} internal",
      netMoveTitle: "Drag the title or use arrow keys to move this card",
      allGroups: "All groups",
      ungrouped: "Ungrouped",
      chooseGroup: "Choose group",
      filterGroups: "Filter by group",
      manageGroups: "Manage groups",
      newGroup: "+ New group",
      createGroup: "Create",
      groupName: "Group name",
      renameGroup: "Edit group",
      editGroupName: "Edit group {name}",
      backToGroups: "Back",
      deleteGroup: "Delete group",
      confirmDeleteGroup: "Confirm deletion",
      groupNameTaken: "This group name is already in use.",
      groupUnavailable: "This group was deleted. Choose another group.",
      deleteGroupImpact: "“{name}” has {active} active and {archived} archived cards. They will become ungrouped and keep their archive status.",
      postedOtherGroup: "Note posted to the selected group.",
      showGroup: "View group",
      groupEmpty: "There are no cards in this group yet.",
      errIncompleteResponse: "The DSH response was incomplete. Retry the same operation.",
      refreshBoard: "Refresh board",
      pendingDiscussion: "Unfinished discussion",
      checkFork: "DSH has not confirmed the fork. Check the native session list for an existing branch before ending this attempt.",
      promptRejected: "The session was saved. DSH rejected the first message. Retry delivery or end this attempt and continue in the session.",
      continuePending: "Resume to finish linking the session or delivering the saved message. Ending the attempt keeps any known session.",
      resumeAttempt: "Resume discussion",
      dismissAttempt: "End this attempt",
      confirmDismiss: "Confirm end",
      discussionRecovered: "Session linked",
      panel: "Whiteboard",
      title: "Notes",
      boardTab: "Board",
      ideaTreeTab: "Nodes",
      tabViews: "Workbench views",
      openCanvas: "Locate on canvas",
      treeEmpty: "No active cards to display",
      treeView: "Node tree",
      treeNodes: "Nodes",
      treePath: "Node path",
      treeRoot: "Root node",
      treeChild: "Child node",
      treeDiscussion: "Discussion",
      treeArchived: "Archived",
      nativeSessionArchived: "Session archived",
      restoreNativeSession: "Restore session",
      restoringNativeSession: "Restoring session…",
      nativeRestoreUnavailable: "Check that the note and node are active, then refresh the board and try again.",
      nativeRestoreFailed: "Could not restore the session. Check its archive status and try again.",
      forkSourceArchived: "The source session is archived. Restore it to start a fork.",
      treeHasChat: "Linked session",
      treeCollapse: "Collapse “{title}”",
      treeExpand: "Expand “{title}”",
      treeStartChat: "Start discussion",
      treeResumeChat: "Continue discussion",
      treeAddChild: "Add child node",
      treeChildTitle: "Child node name",
      treeSaveChild: "Save child node",
      treeFirstMessage: "First message",
      treeChatFrom: "Forks the conversation at “{title}”. Your first message includes the path to this node.",
      treeChatNew: "Starts a new session in this card’s workspace. Your first message includes the path to this node.",
      treeSend: "Send and open session",
      treeArchiveNode: "Archive node",
      archiveNodeSession: "Archive this node and session",
      treeRestoreNode: "Restore node",
      nodeArchivePending: "Node archive is incomplete",
      nodeRestorePending: "Node restore is incomplete",
      finishNodeArchive: "Finish archiving",
      finishNodeRestore: "Finish restoring",
      cancelNodeArchive: "Undo archive",
      cancelNodeRestore: "Undo restore",
      forkSourcePending: "Finish or undo the pending action on the source node before forking.",
      nodeChanged: "This node changed in another window. Review its current state before trying again.",
      turnLatest: "Latest turn",
      turnShow: "View original",
      turnHide: "Hide original",
      turnRefresh: "Refresh original",
      turnLoading: "Loading original messages…",
      turnUnavailable: "Session history is temporarily unavailable. Try again.",
      turnSessionMissing: "DSH could not find the session linked to this node.",
      turnNodeMissing: "The card or node could not be found.",
      turnReadError: "Could not read the original messages. Try again.",
      turnLimit: "This turn exceeds the read limit. Open the original session in DSH to see it.",
      turnInvalid: "The turn record is incomplete. Its original messages could not be displayed.",
      turnUnbound: "This node has no discussion yet.",
      turnEmpty: "This session has no recorded turns yet.",
      turnNumber: "Turn {n}",
      turnQuestion: "Original user messages sent to the agent",
      turnAnswer: "Committed agent reply",
      turnNoQuestion: "This turn contains no displayable user text.",
      turnNoAnswer: "This turn has no committed text reply.",
      turnCompleted: "Completed",
      turnAborted: "Cancelled",
      turnInterrupted: "Interrupted",
      turnBlocked: "Blocked",
      turnFailed: "Ended with an error",
      turnMaxTokens: "Output limit reached",
      turnForked: "Ended at fork",
      turnNotEnded: "No end recorded",
      turnUnknown: "Unknown end reason",
      turnOtherReason: "Other end reason ({reason})",
      turnInheritedOnly: "This session has inherited history and no turns of its own yet.",
      layout: "Board layout",
      childCount: "Child nodes · {n}",
      backToCanvas: "Back to canvas",
      resizePanes: "Resize main pane",
      gridView: "Grid",
      canvasView: "Canvas",
      canvasTools: "Canvas tools",
      canvasSelectionLinks: "Only connections to selection",
      canvasSelectNode: "Select “{title}”",
      canvasFind: "Find a card or node",
      canvasFindByName: "Search by name",
      canvasMoreNodes: "Show more nodes",
      canvasCrossLinks: "Cross-card connections",
      canvasFocusBranch: "Focus on “{title}”",
      canvasHiddenLinks: "{n} hidden connections",
      canvasReturn: "Back to canvas",
      canvasMove: "Move “{title}”. Drag, use the arrow keys, or click the handle and then a destination.",
      canvasPlace: "Choose a position for the card, or press Escape to cancel.",
      canvasFit: "Fit cards",
      canvasZoomIn: "Zoom in",
      canvasZoomOut: "Zoom out",
      canvasResetZoom: "Reset network view to 100%",
      canvasConflict: "This card moved in another window. Its latest position is shown. You can move it again.",
      splitView: "Split",
      cards: "Note list",
      moveCard: "Move “{title}”. Drag or use arrow keys. Home / End moves to either end.",
      archiveBox: "Archive",
      archiveEmpty: "No archived notes yet.",
      backToBoard: "Back to board",
      archiveNoteQuestion: "Archive “{title}”?",
      archiveNoteHint: "You can restore this note from the archive.",
      archiveNoteSessionsHint: "The note and its linked DSH sessions will be archived together. You can restore them from the archive. Previously archived sessions will stay archived.",
      confirmArchiveNote: "Confirm archive",
      retryArchive: "Retry archive",
      retryRestore: "Retry restore",
      syncPending: "Session sync is incomplete.",
      operationUnavailable: "This action is unavailable. Check the note’s current status.",
      cardWriting: "Saving changes to this card…",
      cardArchiving: "Archiving this card…",
      cardRestoring: "Restoring this card…",
      nodeArchiving: "Archiving a node on this card…",
      nodeRestoring: "Restoring a node on this card…",
      checkingArchive: "Checking the result…",
      checkArchiveAgain: "Check again",
      retryArchiveRequest: "Retry this operation",
      checkRunning: "The host is still processing this operation.",
      checkPending: "The operation is unfinished and can resume.",
      checkUnchanged: "The status has not changed yet.",
      checkChanged: "The status changed elsewhere. Check it before proceeding.",
      checkMissing: "The target was removed.",
      checkUnknown: "The result could not be confirmed.",
      networkWriteBlocked: "This endpoint is unavailable for connection changes. You can still view the node.",
      networkReadOnly: "Read only",
      syncFailed: "Some sessions could not be synced. You can retry.",
      sessionRunning: "This session still has work running. Retry when it finishes.",
      placeholder: "Write a note…",
      composerKeys: "Enter to stick · Shift+Enter for a new line",
      composerTitleLimit: "Shorten the first line to {n} characters or fewer.",
      composerBodyLimit: "Shorten the body to {n} characters or fewer.",
      composerAlreadyDeleted: "This note was permanently deleted. To post a new one, clear the input and enter the note again.",
      renameConflict: "Renamed elsewhere to “{title}”. Save again to use the name you entered.",
      search: "Search notes",
      kindHint: "Kind",
      "kind.idea": "Idea",
      "kind.reminder": "Reminder",
      "kind.reference": "Reference",
      stick: "Stick",
      empty: "Your board is empty",
      writeFirstNote: "Write your first note",
      clearSearch: "Clear search",
      noMatch: "No notes match",
      loading: "Loading the board…",
      retry: "Retry",
      editDescription: "Edit description",
      editTitle: "Edit title",
      cardTitle: "Title",
      description: "Description",
      emptyDescription: "No description yet",
      more: "More",
      save: "Save",
      cancel: "Cancel",
      undo: "Undo",
      matchedCount: "{n} of {total}",
      toastArchived: "Note moved to the archive",
      toastRestored: "Note stuck back",
      errNetwork: "Cannot reach the host; is DSH still running?",
      errAuth: "Session expired: reopen the URL printed by the launcher",
      errStorage: "Board storage is unavailable; writes are stopped until the data file is repaired",
      errStale: "This note changed elsewhere; the latest version is shown, try again",
      errGeneric: "Action failed",
      canvasRevealedCard: "Showing “{title}” outside the current filter",
      canvasBackToFilter: "Back to filtered cards",
      canvasClearFilter: "Clear filters",
      versionCatalogOffline: "The release history is unavailable. Check the DSH host’s connection to GitHub and retry.",
      versionPackageMissing: "This version has no verified release package. Refresh the version list.",
      versionDownloadOffline: "Download failed. Check the DSH host’s connection to the mirror and GitHub release assets, then retry.",
      versionIntegrity: "The package SHA-256 differs from the official release asset. Installation stopped.",
      versionCache: "DSH could not save the package. Check cache permissions and free disk space on the host.",
      versionManagerUnavailable: "This connection cannot manage Cardbench in this profile. Check the installation and permissions in DSH Plugins.",
      versionChanged: "The installed version or its source changed. Refresh and select the version again.",
      versionReview: "Review the selected version and confirm any downgrade.",
      versionReceiptUnknown: "The installation outcome is unknown. Check the installed version in DSH Plugins before retrying.",
      versionNativeFailure: "DSH could not complete installation. Check the Plugins page for details.",
      versionBusy: "Another installation is in progress. Refresh when it finishes.",
      errBoardFormat: "The board data was incomplete. Please retry.",
      justNow: "just now",
      minutesAgo: "{n} min ago",
      hoursAgo: "{n} h ago",
      daysAgo: "{n} d ago",
      close: "Close",
      projectPath: "Project path",
      openProject: "Open project session",
      projectNoSession: "No active session. Start a discussion or restore an archived session.",
      discussions: "Discussions",
      showArchived: "Show archived ({n})",
      hideArchived: "Hide archived",
      archiveThread: "Archive discussion",
      archive: "Archive",
      restore: "Restore",
      openDiscussion: "Open discussion",
      discussLabel: "New discussion",
      discussPlaceholder: "What would you like to ask the agent?",
      discussKeys: "Enter to send, Shift+Enter for a new line",
      discussHintUpgrade: "Your first discussion creates a project folder and workspace.",
      startDiscussion: "Start discussion",
      starting: "Opening…",
      toastThreadArchived: "Discussion archived",
      toastDraftArchived: "Draft node archived",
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
  --cb-gutter: clamp(14px, 2.5vw, 32px);
  --cb-accent: var(--dsw-alias-link, var(--dsw-alias-brand-primary));
  --cb-tonal: var(--dsw-alias-state-business-tertiary, var(--dsw-alias-bg-layer-2));
  --cb-on-tonal: var(--dsw-alias-label-primary-bluish, var(--dsw-alias-label-primary));
  --cb-action: color-mix(in srgb, var(--cb-accent) 80%, var(--cb-on-tonal));
  --cb-canvas: color-mix(in srgb, var(--cb-accent) 4%, var(--dsw-alias-bg-base));
  --cb-surface: var(--dsw-alias-bg-layer-1);
  --cb-radius: 16px;
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  background: var(--cb-canvas);
  font: 14px/1.5 Roboto, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.cb-glyph { flex: none; display: block; }
.cb-root :where(button, select, a, input, textarea, summary, [tabindex]):focus-visible {
  outline: 2px solid var(--cb-accent);
  outline-offset: 2px;
}
.cb-topbar {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  padding: calc(var(--dsh-frame-top-clearance, 0px) + 6px) var(--cb-gutter) 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--cb-surface);
}
.cb-tools, .cb-views { display: flex; align-items: center; gap: 4px; }
.cb-tools { margin-inline-start: auto; }
.cb-tab, .cb-tool-btn, .cb-view-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 14px;
  border: 0;
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  background: transparent;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.25;
  cursor: pointer;
}
.cb-tab:hover, .cb-tool-btn:hover, .cb-view-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.cb-tab[aria-selected="true"], .cb-view-btn[aria-pressed="true"] {
  background: var(--cb-tonal);
  color: var(--cb-on-tonal);
  font-weight: 600;
}
.cb-tool-btn { min-width: 36px; padding-inline: 10px; }
.cb-refresh { padding: 0; }
.cb-tool-btn:disabled { opacity: .55; cursor: progress; }
.cb-canvas-filter {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  padding-block: 4px;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.cb-canvas-filter .cb-link { min-height: 32px; }
@media (pointer: coarse) {
  .cb-canvas-filter .cb-link { min-height: 44px; }
}

.cb-head {
  display: flex;
  flex: none;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
  padding: 20px var(--cb-gutter) 14px;
}
.cb-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin-inline-end: auto; min-width: 0; }
.cb-title { margin: 0; font-size: 24px; font-weight: 550; letter-spacing: -.035em; line-height: 1.25; }
.cb-count { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.cb-search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  box-sizing: border-box;
  flex: 0 1 clamp(160px, 24cqw, 340px);
  min-height: 38px;
  padding-inline: 12px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
  cursor: text;
}
.cb-search-box:focus-within, .cb-composer:focus-within {
  outline: 2px solid var(--cb-accent);
  outline-offset: -1px;
}
.cb-search {
  flex: 1;
  min-width: 0;
  width: 100%;
  padding: 5px 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  border: 0;
  font: inherit;
}
.cb-search:focus-visible, .cb-composer .cb-textarea:focus-visible { outline: none; }
.cb-shortcut { padding: 0 5px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 4px; font: 12px/18px system-ui, sans-serif; }
.cb-views {
  gap: 0;
  padding: 2px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--cb-surface);
}
.cb-view-btn { gap: 6px; min-height: 32px; padding: 5px 10px; font-size: 12px; }
.cb-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 2px var(--cb-gutter) 16px; }
.cb-dock { position: relative; flex: none; padding: 6px var(--cb-gutter) 14px; }
.cb-dock-split .cb-composer:not(:focus-within):has(textarea:placeholder-shown) .cb-chips { display: none; }
.cb-dock-split .cb-composer:not(:focus-within) .cb-textarea:placeholder-shown { height: 24px; min-height: 24px; }
.cb-toast-host { position: relative; flex: none; }
.cb-composer {
  box-sizing: border-box;
  max-width: 840px;
  margin-inline: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--cb-surface);
  border-radius: var(--cb-radius);
  padding: 10px 14px;
  box-shadow: 0 2px 6px var(--dsw-alias-border-l1);
}
.cb-textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  min-height: 38px;
  max-height: 140px;
  overflow-y: auto;
  resize: none;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
}
.cb-textarea::placeholder, .cb-search::placeholder { color: var(--dsw-alias-label-secondary); opacity: 1; }
.cb-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
.cb-composer-kinds { display: flex; flex-wrap: wrap; gap: 6px; }
.cb-composer-keys { display: none; color: var(--dsw-alias-label-secondary); font-size: 12px; }
@container cardbench (min-width: 600px) {
  .cb-composer:focus-within .cb-composer-keys { display: inline; }
}
.cb-chip, .cb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary);
  background: var(--cb-surface);
  font-family: inherit;
  font-weight: 500;
  font-size: 13px;
  line-height: 1.4;
  cursor: pointer;
}
.cb-chip { min-height: 28px; padding: 3px 10px; border-radius: 8px; font-size: 12px; }
.cb-btn:hover:enabled, .cb-chip:hover { background: var(--dsw-alias-interactive-bg-hover); }
.cb-chip[aria-pressed="true"] { color: var(--cb-on-tonal); background: var(--cb-tonal); border-color: var(--dsw-alias-border-selected); }
.cb-btn-primary { color: var(--dsw-alias-bg-base); background: var(--cb-action); border-color: transparent; }
.cb-btn-primary:hover:enabled { background: color-mix(in srgb, var(--cb-action) 85%, var(--cb-on-tonal)); }
.cb-chips > .cb-btn-primary { margin-inline-start: auto; min-width: 64px; }
.cb-btn:disabled { color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-button-primary-dimmed); border-color: transparent; cursor: not-allowed; }
.cb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 232px), 1fr)); gap: 12px; align-items: stretch; }
.cb-note {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 138px;
  box-sizing: border-box;
  padding: 14px 16px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--cb-radius);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.cb-note:hover { border-color: var(--dsw-alias-border-l2); box-shadow: 0 2px 5px var(--dsw-alias-border-l1); }
.cb-note-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.cb-note-title { min-width: 0; margin: 0; font-size: 17px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
.cb-note-open { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.cb-note-open:focus-visible { outline: 2px solid var(--dsw-alias-border-selected); }
.cb-child-count {
  justify-self: start; align-self: flex-start; min-height: 24px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 2px 4px; border: 0; border-radius: 4px; background: transparent; color: var(--cb-action); text-align: start;
  font: inherit; font-size: 12px; cursor: pointer;
}
.cb-child-count:hover { background: var(--dsw-alias-interactive-bg-hover); }
.cb-drag-handle {
  display: inline-grid;
  flex: none;
  width: 28px;
  height: 28px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.cb-drag-handle:hover, .cb-drag-handle:focus-visible { background: var(--dsw-alias-bg-layer-2); }
.cb-drag-handle:active { cursor: grabbing; }
.cb-note[data-cb-dragging] { opacity: .4; }
.cb-note[data-cb-drop] { outline: 2px solid var(--cb-accent); outline-offset: -2px; }
.cb-note[data-cb-drop="before"] { box-shadow: inset 0 3px var(--cb-accent); }
.cb-note[data-cb-drop="after"] { box-shadow: inset 0 -3px var(--cb-accent); }
.cb-root .cb-drag-preview {
  position: absolute;
  z-index: 80;
  margin: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  will-change: transform;
  border-color: var(--cb-accent);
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
.cb-data-block { display: grid; gap: 4px; min-width: 0; margin-block: 6px; }
.cb-data-block .cb-link { overflow-wrap: anywhere; }
.cb-data-caption { display: flex; gap: 10px; flex-wrap: wrap; color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }
.cb-recovery { padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; }
.cb-recovery p { margin-block: 6px; }
.cb-note-error { white-space: pre-line; overflow-wrap: anywhere; margin: 5px 0; color: var(--dsw-alias-state-error-primary); }
.cb-operation-status { margin: 4px 0; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.cb-operation-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.cb-note-body {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.cb-note-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  margin-top: auto;
  padding-top: 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.cb-kind {
  display: inline-flex;
  align-items: center;
  align-self: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--cb-kind, var(--dsw-alias-brand-primary)) 10%, var(--cb-surface));
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
}
.cb-kind::before { content: ''; width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--cb-kind, var(--dsw-alias-brand-primary)); }
.cb-note-foot .cb-kind { padding: 0; background: transparent; color: var(--dsw-alias-label-secondary); font-weight: 400; }
.cb-note-restore { margin-inline-start: auto; }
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
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
}
.cb-edit-textarea:focus-visible, .cb-drawer-input:focus-visible {
  outline: 2px solid var(--cb-accent);
  outline-offset: 2px;
  border-radius: 4px;
}
.cb-actions-edit { display: flex; gap: 6px; margin-left: auto; }
.cb-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  min-height: min(100%, 280px);
  box-sizing: border-box;
  padding: 20px 12px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
}
.cb-empty-mark {
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  border-radius: 22px;
  color: var(--cb-on-tonal);
  background: var(--cb-tonal);
}
.cb-empty p { margin: 0; font-size: 17px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.cb-empty .cb-btn { min-height: 36px; padding-inline: 18px; }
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
  box-shadow: 0 4px 12px var(--dsw-alias-border-l2);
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
  background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-border-l2));
}
.cb-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 31;
  width: clamp(420px, 42%, 560px);
  border-radius: 20px 0 0 20px;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  border-left: 1px solid var(--dsw-alias-border-l1);
  box-shadow: -4px 0 16px var(--dsw-alias-border-l2);
}
.cb-drawer-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 20px clamp(16px, 3cqw, 28px) 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.cb-drawer-titles { flex: 1; min-width: 0; }
.cb-drawer-title { margin: 0; font-size: 24px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
.cb-title-trigger {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  max-width: 100%;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.cb-title-trigger span { min-width: 0; overflow-wrap: anywhere; }
.cb-title-trigger .cb-glyph { color: var(--dsw-alias-label-secondary); align-self: center; }
.cb-title-trigger:hover .cb-glyph, .cb-title-trigger:focus-visible .cb-glyph { color: var(--cb-accent); }
.cb-title-editor { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 6px; }
.cb-title-editor input {
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 4px 8px;
  font: inherit;
  font-size: 1.15em;
  font-weight: 600;
}
.cb-drawer-meta { display: flex; align-items: center; gap: 10px; margin-top: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.cb-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 18px clamp(16px, 3cqw, 28px) 20px;
}
.cb-drawer-text { margin: 0; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.cb-drawer-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.cb-note-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.cb-detail-tabs { display: flex; align-items: center; gap: 2px; }
.cb-detail-tabs .cb-tab { min-height: 32px; padding: 5px 9px; border-radius: 6px; }
.cb-overview-panel:not([hidden]) { display: flex; flex-direction: column; gap: inherit; }
.cb-outline-panel, .cb-overview-panel { flex: none; min-width: 0; }
.cb-note-tools > .cb-btn, .cb-more-trigger {
  padding-inline: 8px;
  background: transparent;
  border-color: transparent;
  border-radius: 6px;
}
.cb-note-tools > .cb-btn { color: var(--cb-accent); }
.cb-card-actions { position: relative; margin-inline-start: auto; }
.cb-more-trigger { gap: 4px; color: var(--dsw-alias-label-secondary); }
.cb-more-trigger[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.cb-more-trigger[aria-expanded="true"] .cb-glyph { transform: rotate(180deg); }
.cb-card-action-list {
  position: absolute;
  z-index: 2;
  inset-inline-end: 0;
  top: calc(100% + 4px);
  display: grid;
  min-width: max-content;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  box-shadow: var(--dsw-shadow-panel);
}
.cb-card-action-list .cb-btn { justify-content: flex-start; border: 0; border-radius: 4px; background: transparent; }
.cb-card-action-list .cb-btn:hover:enabled { background: var(--dsw-alias-interactive-bg-hover); }
.cb-description {
  flex: none;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 12px 14px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--cb-surface);
}
.cb-description-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cb-description-head .cb-section-title { margin: 0; }
.cb-description-edit { display: grid; place-items: center; min-width: 32px; min-height: 32px; }
.cb-description-edit:disabled { opacity: .6; cursor: not-allowed; }
.cb-description-empty { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.cb-archive-dialog {
  box-sizing: border-box;
  width: min(380px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 22px;
  overflow: auto;
  overflow-wrap: anywhere;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--cb-surface);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-panel);
}
.cb-archive-dialog::backdrop { background: var(--dsw-alias-bg-mask-1, rgb(0 0 0 / .38)); }
.cb-archive-dialog h3 { margin: 0; font-size: 18px; }
.cb-archive-dialog p { margin: 10px 0 20px; }
.cb-version-dialog { width: min(420px, calc(100vw - 24px)); }
.cb-version-dialog header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.cb-version-dialog h2 { margin: 0; font-size: 18px; }
.cb-version-facts { display: grid; gap: 6px; margin: 16px 0; }
.cb-version-facts div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; }
.cb-version-facts dt { color: var(--dsw-alias-label-secondary); }
.cb-version-facts dd { margin: 0; font-variant-numeric: tabular-nums; }
.cb-version-select { display: grid; gap: 6px; margin-block: 12px; font-weight: 500; }
.cb-version-select select, .cb-version-select input { box-sizing: border-box; width: 100%; min-width: 0; min-height: 36px; padding: 4px 8px; border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px; color: var(--dsw-alias-label-primary); background: var(--cb-surface); font: inherit; }
.cb-version-downgrade { margin-block: 12px; padding: 8px 12px; border-inline-start: 3px solid var(--dsw-alias-border-selected); background: var(--dsw-alias-bg-layer-2); }
.cb-version-downgrade p { margin: 0; }
.cb-version-downgrade label { display: flex; align-items: center; gap: 7px; min-height: 36px; cursor: pointer; }
.cb-version-dialog [role="status"]:not(:empty), .cb-version-dialog .cb-version-activation { margin-block: 12px; }
.cb-version-dialog .cb-confirm-actions { margin-top: 16px; }
.cb-confirm-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.cb-delete-trigger, .cb-btn.cb-delete-confirm { color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary)); }
.cb-btn.cb-delete-confirm { border-color: currentColor; }
.cb-delete-dialog { width: min(440px, calc(100vw - 24px)); }
.cb-delete-dialog fieldset { display: grid; gap: 2px; margin: 14px 0 10px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; }
.cb-delete-dialog legend { padding-inline: 4px; }
.cb-delete-dialog label { display: flex; align-items: center; gap: 8px; min-height: 36px; cursor: pointer; }
.cb-delete-dialog input { flex: none; margin: 0; accent-color: var(--cb-accent); }
.cb-delete-dialog p { margin: 10px 0; }
.cb-delete-counts { margin: 12px 0; }
.cb-delete-counts div { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.cb-delete-counts dd { margin: 0; font-variant-numeric: tabular-nums; font-weight: 600; }
.cb-delete-dialog .cb-confirm-actions { margin-top: 18px; }
.cb-delete-notices { flex: none; overflow-y: auto; max-height: min(25vh, 180px); }
.cb-delete-pending { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; padding: 8px var(--cb-gutter); background: var(--cb-surface); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.cb-delete-pending span { min-width: 0; overflow-wrap: anywhere; }
.cb-detail-threads, .cb-overview-panel > .cb-project-actions { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 14px; }
.cb-section-title {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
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
.cb-project-actions { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; }
.cb-project-details { flex: 1 1 12em; min-width: 0; }
.cb-project-details summary { width: fit-content; padding-block: 4px; color: var(--dsw-alias-label-secondary); font-size: 13px; cursor: pointer; }
.cb-project-details[open] .cb-project-path { margin-top: 5px; white-space: normal; overflow-wrap: anywhere; }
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
.cb-thread-open:enabled:hover .cb-thread-title { color: var(--dsw-alias-label-primary); }
.cb-thread-open:disabled { cursor: default; }
.cb-thread-caption { flex: 1; min-width: 0; display: grid; gap: 2px; }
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
  color: var(--dsw-alias-label-primary);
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
  padding: 12px clamp(16px, 3cqw, 28px) 16px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--cb-canvas);
}
.cb-drawer-foot .cb-drawer-input {
  padding: 8px 12px;
  background: var(--cb-surface);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
}
.cb-discuss-field { display: block; }
.cb-discuss-field > .cb-section-title { display: block; margin-bottom: 6px; }
.cb-drawer-foot-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.cb-drawer-foot-row .cb-btn-primary { margin-inline-start: auto; }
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
  border: 1px solid var(--dsw-alias-border-l2);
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
.cb-scroll-split { container: cardbench-split / size; display: flex; flex-direction: column; }
.cb-detail {
  grid-area: detail;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--cb-radius);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}
.cb-detail .cb-drawer-head { padding: 14px clamp(16px, 3cqw, 28px) 12px; }
.cb-detail .cb-drawer-title { font-size: 22px; }
.cb-detail .cb-drawer-body { gap: 16px; }
.cb-rail { grid-area: rail; min-height: 0; display: flex; flex-direction: column; gap: 7px; overflow-y: auto; }
.cb-note-compact { flex: none; min-height: 0; padding: 7px 10px; }
.cb-note-compact .cb-note-head { margin-bottom: 2px; }
.cb-note-compact .cb-note-title { font-size: 14px; }
.cb-note-compact .cb-note-foot { padding-top: 4px; }
.cb-note[data-current="true"] { border-color: var(--dsw-alias-border-selected); background: var(--cb-tonal); }
.cb-note-compact[data-current="true"] { border-inline-start: 3px solid var(--cb-accent); padding-inline-start: 8px; }
@container cardbench (max-width: 660px) {
  .cb-head { padding: 12px var(--cb-gutter) 10px; }
  .cb-title { font-size: 21px; }
  .cb-scroll { padding: 10px 12px; }
  .cb-dock { padding: 6px 12px 8px; }
  .cb-split { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(195px, 1fr); grid-template-areas: "rail" "detail"; gap: 8px; }
  .cb-rail { flex-direction: row; overflow-x: auto; overflow-y: hidden; }
  .cb-note-compact { width: clamp(128px, 38cqw, 180px); }
  .cb-note-compact .cb-note-foot { display: none; }
  .cb-note-compact .cb-note-open { overflow: hidden; max-width: 100%; text-overflow: ellipsis; white-space: nowrap; }
  .cb-detail .cb-drawer-head { padding: 8px 12px; }
  .cb-detail .cb-drawer-title { font-size: 16px; }
  .cb-detail .cb-drawer-body { gap: 12px; padding: 10px 12px; }
  .cb-detail .cb-drawer-foot { padding: 8px 12px; }
  .cb-scroll-split { overflow-y: auto; }
}
@container cardbench (max-width: 520px) {
  .cb-head { gap: 8px; }
  .cb-heading { flex: 1 1 100%; }
  .cb-search-box { flex: 1; }
  .cb-shortcut { display: none; }
  .cb-grid { grid-template-columns: 1fr; }
  .cb-drawer { width: 100%; border-left: 0; border-radius: 0; }
  .cb-drawer-backdrop { display: none; }
}
/* If the dock and toolbar leave little reading room, let the whole detail
   scroll with the panel. Its title and discussion box move with the body. */
@container cardbench-split (max-height: 350px) {
  .cb-split { flex: none; grid-template-rows: auto; }
  .cb-detail .cb-drawer-body { flex: none; overflow: visible; }
}
@container cardbench-split (max-height: 350px) and (width > 660px) {
  .cb-rail { position: sticky; top: 0; align-self: start; max-height: 100cqh; }
}
@container cardbench (max-width: 400px) {
  .cb-topbar { gap: 3px 6px; padding-inline: 8px; }
  .cb-view-btn { padding-inline: 7px; }
  .cb-view-btn .cb-glyph { display: none; }
  .cb-tab, .cb-tool-btn { padding-inline: 10px; }
  .cb-archive-link span, .cb-version-trigger span { display: none; }
  .cb-refresh, .cb-archive-link, .cb-version-trigger { padding-inline: 0; }
}
@media (pointer: coarse) {
  .cb-version-select select, .cb-version-select input, .cb-version-downgrade label { min-height: 44px; }
  .cb-child-count { min-width: 44px; min-height: 44px; }
  .cb-title-trigger, .cb-title-editor input { min-height: 44px; }
  .cb-tab, .cb-tool-btn, .cb-view-btn, .cb-chip, .cb-btn, .cb-drag-handle, .cb-icon-btn { min-height: 44px; min-width: 44px; }
  .cb-search-box { min-height: 44px; }
}
`;

  // src/client/split-resizer.css
  var split_resizer_default = '.cb-split-resizer { display: none; }\n@container cardbench (width > 660px) {\n  .cb-split {\n    grid-template-columns: minmax(0, var(--cb-primary-width, 65%)) 12px minmax(0, 1fr);\n    grid-template-areas: "detail resizer rail";\n    column-gap: 0;\n  }\n  .cb-split-resizer {\n    grid-area: resizer;\n    display: grid;\n    place-items: center;\n    cursor: col-resize;\n    touch-action: none;\n    user-select: none;\n    outline-offset: -2px;\n  }\n  .cb-split-resizer::after {\n    content: "";\n    width: 3px;\n    height: 32px;\n    border-radius: 3px;\n    background: var(--dsw-alias-border-l1);\n  }\n  .cb-split-resizer:is(:hover, :focus-visible, [data-dragging])::after {\n    background: var(--cb-accent);\n  }\n  .cb-split-resizer:focus-visible { outline: 2px solid var(--dsw-alias-border-selected); }\n}\n';

  // src/client/free-canvas.css
  var free_canvas_default = '.cb-scroll-canvas { display:flex; flex-direction:column; padding:0 var(--cb-gutter) 8px; }\n.cb-canvas-shell { flex:1 0 215px; min-width:0; display:flex; flex-direction:column; }\n.cb-free-canvas {\n  flex:1 0 170px; min-width:0; position:relative; isolation:isolate; overflow:clip;\n  border:1px solid var(--dsw-alias-border-l1); border-radius:var(--cb-radius);\n  background:var(--dsw-alias-bg-base);\n}\n.cb-canvas-ground {\n  position:absolute; inset:0; cursor:grab; touch-action:none;\n  background-image:radial-gradient(circle,var(--dsw-alias-border-l2) 1px,transparent 1.1px);\n  background-size:18px 18px;\n}\n.cb-canvas-ground:active { cursor:grabbing; }\n.cb-canvas-world { position:absolute; inset:0; transform-origin:0 0; pointer-events:none; }\n.cb-canvas-slot { position:absolute; pointer-events:auto; z-index:1; }\n.cb-canvas-slot:has(.cb-frame-fold[aria-expanded=true]) { z-index:2; }\n.cb-canvas-slot:has([data-selected]), .cb-canvas-slot:focus-within { z-index:3; }\n.cb-canvas-slot[data-held] { z-index:4; pointer-events:none; }\n.cb-canvas-slot .cb-note { height:100%; overflow:hidden; }\n.cb-canvas-slot .cb-note-open { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }\n.cb-canvas-slot .cb-note-body, .cb-canvas-slot .cb-blocks { min-height:0; overflow:hidden; }\n.cb-canvas-slot .cb-note-foot { margin-top:auto; flex-shrink:0; }\n.cb-canvas-prompt {\n  position:absolute; inset-block-start:8px; inset-inline-start:8px; max-width:calc(100% - 24px);\n  padding:4px; display:flex; align-items:center; gap:4px;\n  color:var(--cb-ink); background:var(--dsw-alias-bg-layer-1);\n  border:1px solid var(--dsw-alias-border-l1); border-radius:8px;\n}\n.cb-free-canvas[data-placing] .cb-canvas-ground { cursor:crosshair; }\n.cb-canvas-tools-toggle { gap:5px; align-self:center; }\n.cb-canvas-tools {\n  box-sizing:border-box; position:fixed; inset:auto; margin:4px 0;\n  position-area:bottom span-right; position-try-fallbacks:flip-inline, flip-block;\n  width:min(240px, 96cqw); max-height:min(360px, 68dvh); overflow:auto;\n  padding:8px; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--cb-radius);\n  background:var(--dsw-alias-bg-layer-1); color:var(--cb-ink);\n  box-shadow:0 6px 24px var(--dsw-alias-border-l2); font:inherit;\n}\n.cb-canvas-tools:popover-open { display:grid; gap:4px; }\n.cb-canvas-tools .cb-btn { padding:6px 8px; text-align:start; border:0; justify-content:flex-start; }\n.cb-canvas-tools .cb-btn[aria-pressed=true] { background:var(--cb-tonal); color:var(--cb-on-tonal); }\n.cb-canvas-finder {\n  box-sizing:border-box; width:min(30rem, calc(100% - 24px)); max-height:min(70dvh, 36rem);\n  overflow:auto; padding:14px; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--cb-radius);\n  color:var(--cb-ink); background:var(--dsw-alias-bg-layer-1); font:inherit;\n}\n.cb-canvas-finder header { display:flex; align-items:center; justify-content:space-between; gap:8px; }\n.cb-canvas-finder label { display:grid; gap:4px; margin:8px 0; }\n.cb-canvas-finder input {\n  box-sizing:border-box; width:100%; min-height:36px; padding:5px 8px; border:1px solid var(--dsw-alias-border-l2);\n  border-radius:5px; color:var(--cb-ink); background:var(--dsw-alias-bg-base); font:inherit;\n}\n.cb-canvas-find-results { display:grid; }\n.cb-canvas-find-results button {\n  min-width:0; min-height:36px; padding:5px 7px; border:0; border-top:1px solid var(--dsw-alias-border-l1);\n  background:transparent; color:var(--cb-ink); cursor:pointer; font:inherit; text-align:start; overflow-wrap:anywhere;\n}\n.cb-canvas-find-results button:is(:hover, :focus-visible) { background:var(--cb-tonal); color:var(--cb-on-tonal); }\n@media (pointer:coarse) {\n  .cb-canvas-finder :is(input, button) { min-height:44px; }\n}\n.cb-mode-choice, .cb-canvas-zoom { display:flex; align-items:center; justify-content:space-between; gap:4px; }\n.cb-mode-choice { padding:5px 8px; font-size:13px; }\n.cb-mode-choice select {\n  color:var(--cb-ink); background:var(--dsw-alias-bg-layer-1); font:inherit; padding:4px;\n  border:1px solid var(--dsw-alias-border-l2); border-radius:5px;\n}\n.cb-canvas-zoom:not(:first-child) { padding-top:4px; border-top:1px solid var(--dsw-alias-border-l1); }\n.cb-canvas-zoom span { font-size:12px; font-variant-numeric:tabular-nums; }\n\n.cb-frame { position:absolute; box-sizing:border-box; min-width:0; color:var(--cb-ink); }\n.cb-frame-card, .cb-branch-frame {\n  border-radius:var(--cb-radius); background:var(--dsw-alias-bg-layer-1);\n  box-shadow:0 0 0 1px var(--dsw-alias-border-l2), 0 2px 6px var(--dsw-alias-border-l1);\n}\n.cb-frame-note .cb-note {\n  height:100%; min-height:0; border:0; background:transparent; padding:12px;\n}\n.cb-frame-note .cb-note-foot { min-height:25px; padding-top:4px; flex-wrap:nowrap; gap:4px; }\n.cb-frame-note .cb-kind { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-inline-end:auto; }\n.cb-frame-note .cb-note-foot:has(.cb-frame-fold, .cb-frame-proxy) :is(time, .cb-thread-count) { display:none; }\n.cb-frame-note .cb-note-title { flex:1; }\n.cb-frame-note .cb-note-head { gap:2px; }\n.cb-frame-head {\n  box-sizing:border-box; height:44px; display:flex; align-items:center; gap:2px;\n  padding:0 12px 0 4px; min-width:0; border-top:1px solid var(--dsw-alias-border-l1);\n}\n.cb-frame button:is(.cb-frame-open, .cb-frame-fold, .cb-frame-proxy, .cb-frame-title) {\n  display:inline-flex; gap:3px; align-items:center; justify-content:center;\n  min-height:28px; padding:3px 5px; border:0; border-radius:5px;\n  cursor:pointer; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit;\n}\n.cb-frame button:is(.cb-frame-open, .cb-frame-fold, .cb-frame-proxy, .cb-frame-title):is(:hover, :focus-visible) {\n  color:var(--cb-ink); background:var(--dsw-alias-interactive-bg-hover);\n}\n.cb-frame button.cb-frame-title {\n  display:block; flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;\n  text-align:start; color:var(--cb-ink); font-weight:500;\n}\n.cb-frame .cb-frame-fold, .cb-frame .cb-frame-proxy { flex:none; font-size:12px; white-space:nowrap; }\n.cb-frame .cb-frame-proxy { color:var(--cb-action); }\n.cb-frame-head .cb-frame-fold { width:26px; }\n.cb-frame[data-selected] > .cb-frame-head { border-radius:5px; background:var(--cb-tonal); }\n.cb-frame-card[data-selected] { outline:2px solid var(--cb-accent); }\n.cb-frame-wires { position:absolute; top:0; left:0; width:1px; height:1px; overflow:visible; z-index:5; pointer-events:none; }\n.cb-frame-wires.cb-frame-hits { z-index:0; }\n.cb-branch-frame > .cb-frame { z-index:1; }\n.cb-frame-wires [data-canvas-wire] { fill:none; stroke:var(--cb-accent); stroke-width:1.8; }\n.cb-frame-wires [data-emphasis] { stroke-width:2.8; }\n.cb-frame-wires [data-proxy] { stroke-dasharray:5 4; }\n.cb-frame-wire-hit { fill:none; stroke:transparent; stroke-width:12; pointer-events:stroke; cursor:pointer; }\n.cb-canvas-branch {\n  position:absolute; inset:0; padding:12px; box-sizing:border-box; overflow:auto;\n  background:var(--dsw-alias-bg-base); color:var(--cb-ink);\n}\n.cb-canvas-trail {\n  display:flex; gap:5px 8px; align-items:center; flex-wrap:wrap; margin-bottom:12px;\n  color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere;\n}\n.cb-canvas-trail .cb-link { margin:0; }\n.cb-branch-frame { position:relative; max-width:640px; margin-inline:auto; }\n.cb-canvas-proxies {\n  position:absolute; top:8px; inset-inline-end:8px; z-index:4; box-sizing:border-box;\n  width:min(360px,calc(100% - 16px)); max-height:calc(100% - 64px); overflow:auto;\n  padding:10px; border:1px solid var(--dsw-alias-border-l2); border-radius:10px;\n  color:var(--cb-ink); background:var(--dsw-alias-bg-layer-1);\n}\n.cb-canvas-proxies header, .cb-canvas-pair { display:flex; align-items:center; gap:6px; }\n.cb-canvas-proxies header { justify-content:space-between; }\n.cb-canvas-pair { margin-top:5px; border-top:1px solid var(--dsw-alias-border-l1); padding-top:5px; flex-wrap:wrap; }\n.cb-canvas-pair button {\n  min-width:0; padding:3px; background:transparent; cursor:pointer; text-align:start;\n  color:var(--cb-action); border:none; font:inherit; overflow-wrap:anywhere;\n}\n.cb-frame-port {\n  position:absolute; inset-inline-end:-11px; width:22px; height:44px; padding:0; border:0;\n  background:transparent; color:var(--cb-accent); cursor:crosshair; touch-action:none; z-index:1;\n}\n.cb-frame-port::after {\n  content:""; display:block; margin:auto; width:10px; height:10px; box-sizing:border-box;\n  background:var(--dsw-alias-bg-layer-1); border:2px solid currentColor; border-radius:50%;\n}\n.cb-frame-port:hover::after, .cb-frame-port[aria-pressed=true]::after { background:currentColor; }\n.cb-frame-port[data-link-target]::after {\n  background:currentColor; outline:2px solid currentColor; outline-offset:3px;\n}\n.cb-frame-port[aria-disabled=true] { color:var(--dsw-alias-label-secondary); cursor:default; }\n.cb-canvas-preview { position:absolute; inset:0; width:100%; height:100%; z-index:4; pointer-events:none; }\n.cb-canvas-preview path { fill:none; stroke:var(--cb-accent); stroke-width:2; stroke-dasharray:5 3; }\n.cb-canvas-proxies { z-index:6; }\n.cb-port-choices {\n  max-width:min(400px,90vw); max-height:75vh; overflow:auto; padding:12px;\n  color:var(--cb-ink); background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l2); border-radius:8px;\n}\n.cb-port-choices[open] { display:grid; gap:6px; }\n.cb-port-choices .cb-btn { min-height:44px; text-align:start; overflow-wrap:anywhere; }\n.cb-relation-status { position:static; flex:none; max-width:100%; border:0; padding:2px 4px; font-size:12px; }\n.cb-relation-status span { white-space:nowrap; min-width:0; overflow:hidden; text-overflow:ellipsis; }\n.cb-relation-status button { flex:none; }\n.cb-canvas-branch { padding:12px 34px 12px 12px; }\n.cb-canvas-pair [data-canvas-remove] { margin-inline-start:auto; }\n@media (pointer:coarse) {\n  .cb-frame button:is(.cb-frame-open, .cb-frame-fold, .cb-frame-proxy, .cb-frame-title),\n  .cb-canvas-trail button, .cb-canvas-proxies button, .cb-canvas-tools select { min-height:44px; min-width:44px; }\n  .cb-frame-port { inset-inline-end:-22px; width:44px; }\n  .cb-frame-head { padding-inline-end:22px; }\n}\n';

  // src/client/idea-tree.css
  var idea_tree_default = ".cb-outline {\n  container: cardbench-outline / inline-size;\n  min-width: 0;\n}\n.cb-idea-tree {\n  display: grid;\n  grid-template-columns: minmax(188px, .85fr) minmax(0, 1.65fr);\n  align-items: start;\n  gap: clamp(12px, 1.6cqi, 24px);\n  min-width: 0;\n}\n.cb-tree-map, .cb-tree-detail {\n  min-width: 0;\n  box-sizing: border-box;\n  border: 1px solid var(--dsw-alias-border-l1);\n  border-radius: 16px;\n  background: var(--dsw-alias-bg-layer-1);\n}\n.cb-tree-map { overflow: hidden; background: var(--dsw-alias-bg-base); }\n.cb-tree-heading {\n  margin: 0;\n  padding: 16px 18px 6px;\n  font-size: 14px;\n  font-weight: 600;\n}\n.cb-tree-rows { padding: 6px; max-height: 65vh; overflow: auto; }\n.cb-tree-row {\n  position: relative;\n  display: flex;\n  align-items: center;\n  min-height: 40px;\n  padding-inline-start: calc(4px + var(--cb-tree-indent) * clamp(6px, .85cqi, 13px));\n  border-radius: 12px;\n}\n.cb-tree-row:hover { background: var(--dsw-alias-bg-layer-2); }\n.cb-tree-row[data-selected] {\n  background: var(--cb-tonal);\n  color: var(--cb-on-tonal);\n}\n.cb-tree-row button, .cb-tree-path button {\n  color: inherit; font: inherit; background: transparent; border: 0; cursor: pointer;\n}\n.cb-tree-row button:focus-visible, .cb-tree-path button:focus-visible,\n.cb-tree-form :is(textarea, input):focus-visible {\n  outline: 2px solid var(--dsw-alias-border-selected); outline-offset: -1px;\n}\n.cb-tree-toggle, .cb-tree-leaf {\n  display: grid;\n  place-items: center;\n  width: 28px;\n  flex: 0 0 28px;\n  height: 32px;\n  box-sizing: border-box;\n}\n.cb-tree-toggle { padding: 0; border-radius: 50%; }\n.cb-tree-toggle:hover { background: var(--dsw-alias-bg-layer-2); }\n.cb-tree-chevron {\n  width: 7px; height: 7px;\n  border: solid currentColor;\n  border-width: 0 1.5px 1.5px 0;\n  transform: rotate(-45deg);\n}\n.cb-tree-chevron[data-expanded] { transform: rotate(45deg) translate(-1px, -1px); }\n.cb-tree-leaf::before {\n  content: '';\n  width: 6px; height: 9px;\n  border-inline-start: 1px solid var(--dsw-alias-border-l2);\n  border-bottom: 1px solid var(--dsw-alias-border-l2);\n  transform: translateY(-2px);\n}\n.cb-tree-select {\n  flex: 1; min-width: 0;\n  display: flex; align-items: center; gap: 7px;\n  text-align: start; padding: 7px 10px 7px 2px; min-height: 36px;\n  border-radius: 8px;\n}\n.cb-tree-row-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.cb-tree-row[data-selected] .cb-tree-row-title { font-weight: 600; }\n.cb-tree-tag {\n  flex: none; padding: 1px 7px; color: var(--dsw-alias-label-secondary); font-size: 12px;\n  border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1);\n}\n.cb-tree-session-icon {\n  position: relative; flex: none; width: 10px; height: 7px; border-radius: 3px;\n  border: 1px solid var(--dsw-alias-label-secondary); margin-inline-start: auto;\n}\n.cb-tree-session-icon::after {\n  content: ''; position: absolute; left: 2px; bottom: -3px; height: 3px;\n  border-inline-start: 1px solid var(--dsw-alias-label-secondary); transform: skew(-25deg);\n}\n.cb-tree-detail { padding: clamp(16px, 2.2cqi, 32px); }\n.cb-tree-path { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 16px; }\n.cb-tree-path, .cb-tree-meta { color: var(--dsw-alias-label-secondary); font-size: 12px; }\n.cb-tree-path button { padding: 4px; border-radius: 6px; text-align: start; }\n.cb-tree-path button:hover { background: var(--dsw-alias-bg-layer-2); }\n.cb-tree-path > * { max-width: 100%; overflow-wrap: anywhere; }\n.cb-tree-meta { display: flex; gap: 8px; align-items: center; }\n.cb-tree-node-title { margin: 4px 0 16px; line-height: 1.3; font-size: clamp(20px, 2.2cqi, 26px); font-weight: 550; overflow-wrap: anywhere; }\n.cb-tree-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }\n.cb-tree-actions .cb-link { margin: 0; }\n.cb-tree-form {\n  display: grid; gap: 12px; margin-top: 16px; padding: 14px;\n  border-radius: 12px; background: var(--dsw-alias-bg-base);\n}\n.cb-tree-form label { display: grid; min-width: 0; gap: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; }\n.cb-tree-context { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }\n.cb-tree-form :is(input, textarea) {\n  box-sizing: border-box; min-width: 0; width: 100%; padding: 10px 12px;\n  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;\n  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px;\n}\n.cb-tree-form textarea { resize: vertical; min-height: 68px; }\n.cb-tree-detail .cb-drawer-error { margin: 10px 0 0; overflow-wrap: anywhere; }\n.cb-turn-history { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); }\n.cb-turn-history header { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; }\n.cb-turn-history h3 { margin: 0; font-size: 14px; font-weight: 600; }\n.cb-turn-history .cb-link { margin: 0; }\n.cb-turn-content { margin-top: 9px; }\n.cb-turn-meta { display: flex; flex-wrap: wrap; gap: 4px 9px; color: var(--dsw-alias-label-secondary); font-size: 12px; }\n.cb-turn-meta strong { color: var(--dsw-alias-label-primary); }\n.cb-turn-records h4 { margin: 12px 0 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); }\n.cb-turn-text {\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  margin: 3px 0 7px;\n  padding-inline-start: 8px;\n  border-inline-start: 2px solid var(--dsw-alias-border-l2);\n}\n.cb-turn-empty { margin: 4px 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }\n.cb-turn-error { margin: 5px 0; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }\n.cb-turn-content > .cb-btn { margin-top: 5px; }\n@container cardbench-outline (max-width: 650px) {\n  .cb-idea-tree { grid-template-columns: minmax(0, 1fr); align-content: start; gap: 8px; }\n  .cb-tree-rows { max-height: 34vh; }\n  .cb-tree-detail { padding: 16px; }\n  .cb-tree-path { margin-bottom: 9px; }\n}\n@media (pointer: coarse) {\n  .cb-tree-toggle, .cb-tree-leaf { width: 44px; flex-basis: 44px; height: 44px; }\n  .cb-tree-select, .cb-tree-path button { min-height: 44px; }\n}\n";

  // src/client/entry.js
  window.__ModuleLoader__.load({
    id: "dsh-cardbench",
    factory(require2) {
      const React = require2("react");
      const NS = "cardbench";
      const PANEL_ID = "cardbench";
      return {
        inject: ["slots", "locale"],
        apply(ctx) {
          const clientServices = { uiWorkspace: null, workspaces: null, pluginManager: null };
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
          const GroupPicker = createGroupPicker({ React, controller, tr, format });
          const { DragHandle, useArrangement } = createBoardArrangement({ React, storageKey: "dsh-cardbench.order.v1" });
          const renderers = new BlockRenderers();
          const CardBody = createContentView(React, { registry: renderers });
          const notes = createNoteViews({
            React,
            controller,
            tr,
            format,
            CardBody,
            DragHandle,
            GroupPicker
          });
          const IdeaTree = createIdeaTreeView({ React, tr, controller });
          const Drawer = createDetailView({
            React,
            controller,
            tr,
            format,
            CardBody,
            notes,
            IdeaTree
          });
          const SplitResizer = createSplitResizer(React);
          const stylesheet = [board_default, split_resizer_default, idea_tree_default, free_canvas_default, groups_default].join("\n");
          const { WhiteboardPage, SidebarIcon } = createBoardViews({
            React,
            controller,
            tr,
            format,
            notes,
            Drawer,
            useArrangement,
            stylesheet,
            SplitResizer,
            versionActions: createVersionActions(tr, () => clientServices.pluginManager)
          });
          globalThis.__CARD_BENCH__ = { phase: "apply", at: (/* @__PURE__ */ new Date()).toISOString(), seats: {} };
          ctx.effect(() => () => controller.disposeOperations(), "cardbench: pending operations");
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
          if (ctx.provide) {
            try {
              ctx.provide("cardbenchRenderers", {
                register(type, version, component) {
                  if (!Number.isSafeInteger(version) || version < 1) throw new TypeError("Expected a positive block version");
                  return renderers.register(type, component, version);
                }
              });
            } catch (error) {
              noteSeat("cardbenchRenderers", false, error);
            }
          }
          ctx.inject(["remote", "remote.pluginManager"], (scope) => {
            scope.effect(() => {
              clientServices.pluginManager = scope.remote.pluginManager;
              return () => {
                clientServices.pluginManager = null;
              };
            }, "cardbench: version management");
          });
          try {
            ctx.inject(["workspaces"], (scope) => {
              scope.effect(() => {
                const workspaces = scope.workspaces;
                clientServices.workspaces = workspaces;
                const stop = controller.followSessionArchives(workspaces.list);
                return () => {
                  stop();
                  if (clientServices.workspaces === workspaces) clientServices.workspaces = null;
                };
              }, "cardbench: native session archives");
            });
          } catch (error) {
            noteSeat("workspaces", false, error);
          }
          try {
            ctx.inject(["uiWorkspace", "layout", "sessions", "workspaces"], (scope) => {
              scope.effect(() => {
                clientServices.uiWorkspace = scope.uiWorkspace;
                clientServices.layout = scope.layout;
                clientServices.sessions = scope.sessions;
                const stop = watchExternalSessionArchives(scope.layout, scope.workspaces.list, scope.sessions.list);
                noteSeat("clientServices", true);
                return () => {
                  stop?.();
                  clientServices.uiWorkspace = null;
                  clientServices.layout = null;
                  clientServices.sessions = null;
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
