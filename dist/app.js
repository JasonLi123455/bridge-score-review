(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const scoring = globalThis.BridgeScoring;
  const directions = [["N", "北"], ["S", "南"], ["E", "东"], ["W", "西"]];
  const vulnerabilityNames = {None: "双方无局", NS: "南北有局", EW: "东西有局", Both: "双方有局"};
  const fields = {
    declarer: "庄家", contract: "定约", lead: "首攻", result: "结果", writtenScore: "手写分",
  };
  const initialCorners = [
    {x: .30, y: .18}, {x: .69, y: .18}, {x: .69, y: .72}, {x: .30, y: .72},
  ];
  const localKey = "bridge-club-weekly-draft-v1";
  const maxPbnBytes = 256 * 1024;
  const blankState = () => ({
    title: "", boardCount: 24, tableCount: 5, format: "imp", mode: "mean", trimThreshold: 3,
    pbnText: "", pbnName: "", rows: [], roster: {}, review: {}, photos: {},
  });
  let state = blankState();
  let activeTable = 1;
  let result;
  let capabilities = {};
  let shareId = null;
  let revision = 0;
  let shareConflict = false;
  let syncTimer;
  let syncInFlight = false;
  let syncAgain = false;
  let noticeTimer;
  let ocrBusy = false;
  let ocrBatch = null;
  let gridRequest = 0;
  let downloading = false;
  let sourceBoard = 1;
  let priorityOnly = false;
  let pbnCache = {text: "", deals: null, error: "", analysis: "idle"};
  let pbnFileRequest = 0;

  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);
  const limitString = (value, max) => typeof value === "string" ? value.slice(0, max) : "";
  const scoreText = (number) => number == null ? "—" : number > 0 ? "+" + number : String(number);
  const sequence = (count) => Array.from({length: count}, (_, index) => index + 1);
  const cloneCorners = () => initialCorners.map(({x, y}) => ({x, y}));

  function readDraft(input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
      !Number.isInteger(input.boardCount) || input.boardCount < 1 || input.boardCount > 24 ||
      !Number.isInteger(input.tableCount) || input.tableCount < 1 || input.tableCount > 8 ||
      !["mean", "trim"].includes(input.mode) || !Array.isArray(input.rows)) {
      throw new Error("草稿格式有误，请选择本工具导出的 JSON 草稿。");
    }
    const draft = {...blankState(), title: limitString(input.title, 80),
      boardCount: input.boardCount, tableCount: input.tableCount, mode: input.mode,
      format: input.format === "mp" ? "mp" : "imp",
      trimThreshold: Number.isSafeInteger(input.trimThreshold) && input.trimThreshold >= 3 ? input.trimThreshold : 3,
      pbnName: limitString(input.pbnName, 200),
      pbnText: typeof input.pbnText === "string" && input.pbnText.length <= maxPbnBytes ? input.pbnText : "",
    };
    const known = new Set();
    for (const source of input.rows) {
      if (!source || !Number.isInteger(source.table) || !Number.isInteger(source.board)
        || source.table < 1 || source.table > draft.tableCount
        || source.board < 1 || source.board > draft.boardCount) continue;
      const key = source.table + "/" + source.board;
      if (known.has(key)) throw new Error("草稿里出现同一桌、同一副的重复记录。");
      known.add(key);
      const row = {table: source.table, board: source.board, confirmed: source.confirmed === true};
      for (const field of Object.keys(fields)) row[field] = limitString(source[field], 30);
      if (Array.isArray(source.ocrWarnings)) {
        row.ocrWarnings = source.ocrWarnings.slice(0, 12).map((value) => limitString(value, 130));
      }
      if (Array.isArray(source.ocrDetails)) {
        row.ocrDetails = source.ocrDetails.slice(0, 12).map((value) => limitString(value, 130));
      }
      if (Object.hasOwn(source, "ocrScore")) {
        row.ocrScore = source.ocrScore === null ? null : limitString(source.ocrScore, 30);
      }
      if (source.raw && typeof source.raw === "object") {
        row.raw = Object.fromEntries(["declarer", "contract", "lead", "result", "ns", "ew"]
          .map((key) => [key, limitString(source.raw[key], 50)]));
      }
      const core = ["contract", "declarer", "result"];
      if (source.specialist && core.every((key) => Number.isFinite(source.ocrCoreRisks?.[key])
        && source.ocrCoreRisks[key] >= 0 && (source.confidence?.[key] === null
          || (Number.isFinite(source.confidence?.[key]) && source.confidence[key] >= 0 && source.confidence[key] <= 100)))) {
        const specialist = Object.fromEntries([...core, "lead"].flatMap((key) => {
          const vote = source.specialist[key];
          return typeof vote?.prediction === "string" && vote.prediction.length <= 16
            && Number.isFinite(vote.confidence) && vote.confidence >= 0 && vote.confidence <= 1
            ? [[key, {prediction: vote.prediction, confidence: vote.confidence}]] : [];
        }));
        if (Object.keys(specialist).length) {
          row.specialist = specialist;
          row.ocrCoreRisks = Object.fromEntries(core.map((key) => [key, source.ocrCoreRisks[key]]));
          row.confidence = Object.fromEntries(core.map((key) => [key, source.confidence[key]]));
        }
      }
      draft.rows.push(row);
    }
    for (const table of sequence(draft.tableCount)) {
      const names = input.roster?.[table];
      if (names) draft.roster[table] = Object.fromEntries(directions
        .map(([direction]) => [direction, limitString(names[direction], 80)]));
      draft.review[table] = input.review?.[table] === true;
      const photo = input.photos?.[table];
      if (typeof photo?.data === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo.data)
        && photo.data.length < 950000) {
        const corners = Array.isArray(photo.corners) && photo.corners.length === 4
          && photo.corners.every((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)
            && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)
          ? photo.corners.map(({x,y}) => ({x,y})) : cloneCorners();
        draft.photos[table] = {data: photo.data, name: limitString(photo.name, 120), corners,
          issue: limitString(photo.issue, 170),
          recognized: photo.recognized === true, placement: photo.placement === "manual" ? "manual"
            : photo.placement === "auto" ? "auto" : undefined};
        if (photo.placement === "auto" && ["geometry", "original", "robust"].includes(photo.alignmentMode)) {
          draft.photos[table].alignmentMode = photo.alignmentMode;
        }
      }
    }
    return draft;
  }

  function notice(message) {
    clearTimeout(noticeTimer);
    $("notice").textContent = message;
    $("notice").hidden = false;
    noticeTimer = setTimeout(() => {$("notice").hidden = true;}, 5700);
  }

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function filename() {
    return state.title.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, "-") || "桥协周常";
  }

  function saveLocal() {
    try {
      localStorage.setItem(localKey, JSON.stringify({draft: state, shareId, revision}));
      if (!shareId) $("save-status").textContent = "草稿已保存在此浏览器。";
    } catch {
      $("save-status").textContent = "浏览器存储已满，请下载草稿备份。";
    }
  }

  function save() {
    saveLocal();
    if (!shareId || shareConflict) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => void saveShared(), 550);
  }

  async function saveShared() {
    if (!shareId || shareConflict) return;
    if (syncInFlight) { syncAgain = true; return; }
    syncInFlight = true;
    const currentId = shareId;
    try {
      const response = await fetch("/api/drafts/" + currentId, {
        method: "PUT", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({draft: state, revision}),
      });
      const body = await response.json();
      if (currentId !== shareId) return;
      if (response.status === 409) {
        shareConflict = true;
        $("save-status").textContent = "另一设备已保存。你可先下载本机草稿，再用共享链接载入最新版本。";
        return;
      }
      if (!response.ok) throw new Error(body.error || body.message || "共享草稿保存失败。");
      revision = body.revision;
      $("save-status").textContent = "共享草稿已保存。";
      saveLocal();
    } catch (error) {
      if (currentId === shareId) $("save-status").textContent = "共享保存失败，本机草稿可下载备份。";
    } finally {
      syncInFlight = false;
      if (syncAgain) {syncAgain = false; void saveShared();}
    }
  }

  function rowAt(table, board, create = false) {
    let row = state.rows.find((a) => a.table === table && a.board === board);
    if (!row && create) {
      row = {table, board, contract: "", declarer: "", lead: "", result: "", writtenScore: "", confirmed: false};
      state.rows.push(row);
    }
    return row;
  }

  function recordsFor(table) {
    return result.boards.map((board) => board.records[table - 1]);
  }

  function renderRoster() {
    $("roster").innerHTML = directions.map(([direction, label]) =>
      '<label>' + label + '家<input maxlength="80" data-direction="' + direction
      + '" value="' + escape(state.roster[activeTable]?.[direction]) + '" placeholder="原表姓名或缩写"></label>'
    ).join("");
  }

  function renderRows() {
    $("rows").innerHTML = sequence(state.boardCount).map((board) => {
      const row = rowAt(activeTable, board) || {};
      const {vulnerability} = scoring.boardInfo(board);
      const opts = [["", "—"], ...directions].map(([direction, label]) =>
        '<option value="' + direction + '"' + ((row.declarer || "") === direction ? " selected" : "")
        + ">" + label + "</option>").join("");
      const input = (field, placeholder, extra = "") =>
        '<label class="field"><span class="field-label">' + fields[field]
        + '</span><input aria-label="第 ' + board + ' 副' + fields[field] + '" data-field="' + field
        + '" maxlength="24" autocomplete="off" spellcheck="false" placeholder="' + placeholder + '" value="'
        + escape(row[field]) + '" ' + extra + '></label>';
      return '<div class="score-row" data-board="' + board + '"><div class="score-fields">'
        + '<div class="board-meta"><span class="board-label">' + board + '<span class="visually-hidden"> 副</span></span>'
        + '<span class="board-vulnerability" data-vulnerability="' + vulnerability + '">' + vulnerabilityNames[vulnerability] + '</span></div>'
        + '<label class="field"><span class="field-label">庄家</span><select data-field="declarer" aria-label="第 '
        + board + ' 副庄家">' + opts + '</select></label>'
        + input("contract", "4S / AP") + input("lead", "HX") + input("result", "= / +1")
        + input("writtenScore", "可留空", 'inputmode="text"')
        + '<div class="field"><span class="field-label">南北净分</span><output class="computed">—</output></div>'
        + '</div><div class="row-issue" hidden></div></div>';
    }).join("");
  }

  function reviewMessages(record, entry) {
    const ocrScore = entry?.ocrScore === undefined && entry?.raw
      ? (Boolean(entry.raw.ns) === Boolean(entry.raw.ew) ? "" : String(entry.raw.ns ? Number(entry.raw.ns) : -Number(entry.raw.ew)))
      : entry?.ocrScore;
    const isOcrScore = Boolean(ocrScore) && ocrScore === entry?.writtenScore;
    const optionalWarning = (message) => (message.startsWith("首攻格式") && Boolean(entry?.raw?.lead)
      && entry.raw.lead === entry.lead)
      || (isOcrScore && /^(原写南北得分|原写得分)/.test(message));
    const genericOcr = (message) => /字迹需要核对|栏有字迹，未能读出|手写得分未能判定|南北分和东西分都有识别/.test(message);
    const warnings = entry?.ocrWarnings || [];
    const priority = entry?.confirmed && record.status !== "invalid" ? [] : [
      ...record.errors, ...record.warnings.filter((message) => !optionalWarning(message)),
      ...warnings.filter((message) => !genericOcr(message)),
    ];
    const details = [
      ...record.warnings.filter(optionalWarning), ...warnings.filter(genericOcr), ...(entry?.ocrDetails || []),
    ];
    // The specialist can corroborate existing reads or request another look.
    // It never changes a scored field or clears a substantive validation warning.
    const core = ["contract", "declarer", "result"];
    const grammar = {contract: /^(?:AP|[1-7](?:C|D|H|S|NT)X{0,2})$/,
      declarer: /^[NESW]$/, result: /^(?:=|[+-](?:[1-9]|1[0-3]))$/};
    if (!entry?.confirmed && entry?.specialist && core.every((field) => Number.isFinite(entry.ocrCoreRisks?.[field])
      && entry.ocrCoreRisks[field] >= 0 && (entry.confidence?.[field] === null
        || (Number.isFinite(entry.confidence?.[field]) && entry.confidence[field] >= 0 && entry.confidence[field] <= 100)))) {
      const votes = core.flatMap((field) => {
        const vote = entry.specialist[field];
        return typeof vote?.prediction === "string" && grammar[field].test(vote.prediction)
          && Number.isFinite(vote.confidence) && vote.confidence >= 0 && vote.confidence <= 1
          ? [{field, prediction: vote.prediction, confidence: vote.confidence}] : [];
      });
      const required = entry.contract === "AP" ? ["contract"] : core;
      const suspect = required.filter((field) => (entry.confidence[field] ?? 0) < 90 || entry.ocrCoreRisks[field] >= 1.05);
      const corroborated = (suspect.length ? suspect : required).every((field) => votes.some((vote) =>
        vote.field === field && vote.confidence >= .80 && vote.prediction === entry[field]));
      const disagreements = votes.filter((vote) => vote.confidence >= .80 && vote.prediction !== entry[vote.field]);
      const softWarning = "多次识别的核心字段证据不足或有分歧，请核对原图。";
      if (priority.length === 1 && priority[0] === softWarning && corroborated && !disagreements.length
        && record.score !== null && (entry.writtenScore === "" || Number(entry.writtenScore) === record.score)) {
        priority.pop();
        details.push("专项手写模型支持原识别的可疑字段，可按正常流程核验。");
      }
      const highDisagreements = disagreements.filter((vote) => vote.confidence >= .95);
      if (highDisagreements.length) {
        const labels = {contract: "定约", declarer: "庄家", result: "结果"};
        const suggestions = highDisagreements.map((vote) => `${labels[vote.field]}（专项识别 ${vote.prediction}）`);
        priority.push(`专项手写模型存在不同读数：${suggestions.join("、")}，请核对原图。`);
      }
    }
    priority.push(...(record.logicWarnings || []));
    return {priority: [...new Set(priority)], details: [...new Set(details)]};
  }

  function editScoreField(row, field, value) {
    if (row[field] === value) return;
    row[field] = value;
    delete row.specialist;
    delete row.ocrCoreRisks;
    if (field === "writtenScore") row.ocrScore = null;
    if (field !== "lead") row.ocrWarnings = [];
  }

  function renderRowStatus() {
    const hasPhoto = Boolean(state.photos[activeTable]);
    let priorities = 0;
    for (const record of recordsFor(activeTable)) {
      const element = $("rows").querySelector('[data-board="' + record.board + '"]');
      if (!element) continue;
      element.querySelector("output").textContent = scoreText(record.score);
      const entry = rowAt(activeTable, record.board);
      const {priority: messages} = reviewMessages(record, entry);
      if (messages.length) priorities += 1;
      element.hidden = priorityOnly && !messages.length && !element.contains(document.activeElement);
      element.classList.toggle("priority-row", Boolean(messages.length));
      const note = element.querySelector(".row-issue");
      const showSource = hasPhoto && (state.photos[activeTable].recognized || Boolean(messages.length));
      note.hidden = !messages.length && !showSource;
      note.innerHTML = escape(messages.join(" ")) + (showSource
        ? ' <button type="button" class="row-source" data-source="' + record.board + '">看这一副原图</button>' : "");
    }
    $("priority-count").textContent = priorities ? `${priorities} 副建议优先核对` : "当前无优先核验项";
    $("priority-filter").setAttribute("aria-pressed", String(priorityOnly));
    $("priority-filter").textContent = priorityOnly ? "显示全部牌副" : "只看优先项";
    $("priority-filter").disabled = !priorities && !priorityOnly;
  }

  function renderStandings() {
    const tables = result.tables;
    const mp = state.format === "mp";
    const labels = ["副", mp ? "满分" : "Datum", ...tables.map(({table}) => table + "桌")];
    const cells = (values, element) => values
      .map((value) => "<" + element + ">" + value + "</" + element + ">").join("");
    const boards = result.boards.map((board) => "<tr>" + cells([board.board,
      mp ? board.mpTop ?? "—" : scoreText(board.datum),
      ...board.records.map((row) => mp ? row.nsMp ?? "—" : scoreText(row.imp))], "td")
      + "</tr>").join("");
    const totals = tables.map((table) => mp ? (table.mpTop ? `${(100 * table.nsMp / table.mpTop).toFixed(2)}%` : "—")
      : scoreText(table.nsImp));
    $("summary-title").textContent = mp ? "逐副南北 MP 预览" : "Datum 与 IMP 预览";
    $("standings").innerHTML = '<table><thead><tr>' + cells(labels, "th") + '</tr></thead><tbody>'
      + boards + '</tbody><tfoot><tr>' + cells([mp ? "南北 MP 百分比" : "南北 IMP 合计", "", ...totals], "th")
      + "</tr></tfoot></table>";
  }

  function parsePbn(text) {
    try {
      if (text && !globalThis.BridgeLogic) throw new Error("PBN 检查组件未加载，请刷新网页后重试。");
      return {text, deals: text ? globalThis.BridgeLogic.parsePbn(text) : null, error: "", analysis: "idle"};
    } catch (error) {
      return {text, deals: null, error: error.message, analysis: "idle"};
    }
  }

  function readPbn(text) {
    if (pbnCache.text !== text) pbnCache = parsePbn(text);
    return pbnCache;
  }

  function startPbnAnalysis(parsed) {
    if (!parsed.deals || parsed.analysis !== "idle") return;
    parsed.analysis = "running";
    const complete = (status) => {
      parsed.analysis = status;
      if (pbnCache === parsed && state.pbnText === parsed.text) update();
    };
    void globalThis.BridgeLogic.analyze(parsed.deals).then(() => complete("done"), () => complete("limited"));
  }

  function updateSettings({deals, error, analysis}) {
    const adaptive = state.mode === "trim";
    $("settings-summary").textContent = `${state.format.toUpperCase()} · Datum ${adaptive ? "自适应" : "平均"}`
      + (state.pbnText ? " · PBN" : "");
    $("scoring-format").value = state.format;
    $("mode").value = state.mode;
    $("trim-setting").hidden = !adaptive;
    if (document.activeElement !== $("trim-threshold")) $("trim-threshold").value = state.trimThreshold;
    $("mode-hint").textContent = (adaptive
      ? `同一副有 ${state.trimThreshold} 条及以上有效成绩时去掉一个最高分和一个最低分，再取平均。其余直接平均。`
      : "每副的全部有效成绩直接取平均。")
      + (state.format === "mp" ? " MP 成绩单显示逐副 MP，逐副对比仍显示 Datum 和 IMP。" : "");
    $("remove-pbn").hidden = !state.pbnText;
    const detail = {
      running: "正在计算双明手参考墩数…",
      done: "双明手检查已就绪，提示仅供核验。",
      limited: "首攻归属可核对。双明手检查未全部完成。",
    }[analysis] || "";
    const pbnStatus = error || (deals
      ? `${state.pbnName || "已载入 PBN"} · 已读取 ${deals.size} 副。${detail}`
      : "选择本场牌型文件后，系统会自动核对首攻归属与双明手参考墩数。");
    if ($("pbn-status").textContent !== pbnStatus) $("pbn-status").textContent = pbnStatus;
    $("export-datum").textContent = state.format === "mp" ? "逐副 MP PDF" : "Datum PDF";
  }

  function update() {
    result = scoring.calculateResults(state, state.rows);
    const parsed = readPbn(state.pbnText);
    startPbnAnalysis(parsed);
    const {deals} = parsed;
    if (deals) {
      for (const board of result.boards) {
        for (const record of board.records) {
          if (record.score !== null) record.logicWarnings = globalThis.BridgeLogic.checkRecord(record, deals);
        }
      }
    }
    const reviewed = sequence(state.tableCount).filter((table) => state.review[table]).length;
    $("review-summary").textContent = result.playedCount + " 条成绩 · " + reviewed + "/" + state.tableCount + " 桌已核验"
      + (parsed.analysis === "running" ? " · 正在检查牌谱" : "");
    updateSettings(parsed);
    $("tables").innerHTML = sequence(state.tableCount).map((table) =>
      '<button type="button" class="button secondary" data-table="' + table
      + '" aria-current="' + String(table === activeTable) + '" aria-label="第 ' + table
      + ' 桌' + (state.review[table] ? "，已核验" : "") + '">' + table + " 桌"
      + (state.review[table] ? ' <span aria-hidden="true">✓</span>' : "") + "</button>").join("");
    const valid = recordsFor(activeTable);
    const invalid = valid.filter((entry) => entry.status === "invalid").length;
    const played = valid.filter((entry) => entry.score !== null).length;
    const logicFlags = valid.filter((entry) => entry.logicWarnings?.length).length;
    const reviewedHere = state.review[activeTable] === true;
    $("table-title").textContent = "第 " + activeTable + " 桌";
    $("table-state").textContent = reviewedHere ? "已核验" : "待核验";
    $("table-state").classList.toggle("pending", !reviewedHere);
    $("table-review-note").textContent = (invalid ? "还有 " + invalid + " 副需要补齐或修正。"
      : played + " 副有成绩，" + (state.boardCount - played) + " 副留空。")
      + (logicFlags ? ` PBN 提示 ${logicFlags} 副。` : "");
    $("confirm-table").textContent = reviewedHere ? "本桌已核验" : "确认本桌（含空行）";
    $("confirm-table").disabled = reviewedHere || invalid > 0;
    const ready = result.canExport && reviewed === state.tableCount;
    const needsUpdatedExport = state.format === "mp" || state.mode === "trim";
    const advancedUnavailable = needsUpdatedExport && capabilities.nativeExport && !capabilities.advancedExport;
    $("export-status").textContent = ready ? "全部桌已核验，可以下载成绩。"
      : "核验全部桌后可导出，空桌也需确认。";
    $("export-native").disabled = !ready || !capabilities.nativeExport || advancedUnavailable || downloading;
    $("export-datum").disabled = !ready || downloading;
    $("export-comparison").disabled = !ready || downloading;
    $("shared-controls").hidden = !capabilities.sharedDrafts;
    $("native-status").textContent = advancedUnavailable ? "请重开计分启动器以使用新版 ZIP 导出。"
      : capabilities.nativeExport ? "ZIP 包含原生 .xls 计分表与两份 PDF。"
        : "原生 .xls 需要 Windows、WPS 表格和本地授权模板。可单独下载两份 PDF。";
    const photo = state.photos[activeTable];
    $("photo-actions").hidden = !photo;
    $("photo-label").textContent = photo?.name || "";
    $("photo-issue").hidden = !photo?.issue;
    $("photo-issue").textContent = photo?.issue || "";
    updatePhotoControls();
    renderRowStatus();
    renderStandings();
  }

  function render() {
    $("title").value = state.title;
    $("table-count").value = state.tableCount;
    $("board-count").value = state.boardCount;
    renderRoster();
    renderRows();
    update();
  }

  function changeTable(table) {
    activeTable = table;
    renderRoster();
    renderRows();
    update();
    $("tables").querySelector('[data-table="' + table + '"]')?.focus({preventScroll: true});
  }

  function resetReview(table) {
    state.review[table] = false;
    for (const row of state.rows) if (row.table === table) row.confirmed = false;
  }

  function discardSpecialistForTable(table) {
    let changed = false;
    for (const row of state.rows) if (row.table === table && row.specialist) {
      delete row.specialist;
      delete row.ocrCoreRisks;
      changed = true;
    }
    return changed;
  }

  $("tables").addEventListener("click", (event) => {
    const target = event.target.closest("[data-table]");
    if (target) changeTable(Number(target.dataset.table));
  });
  $("roster").addEventListener("input", ({target}) => {
    const direction = target.dataset.direction;
    if (!direction) return;
    const people = state.roster[activeTable] ||= {};
    people[direction] = target.value;
    resetReview(activeTable);
    update();
    save();
  });
  $("rows").addEventListener("input", ({target}) => {
    const field = target.dataset.field;
    const board = Number(target.closest(".score-row")?.dataset.board);
    if (!field || !board) return;
    const row = rowAt(activeTable, board, true);
    editScoreField(row, field, target.value);
    resetReview(activeTable);
    update();
    save();
  });
  $("rows").addEventListener("click", ({target}) => {
    const button = target.closest("[data-source]");
    if (button) void viewRowImage(Number(button.dataset.source));
  });
  $("rows").addEventListener("focusout", (event) => {
    const row = event.target.closest(".score-row");
    if (priorityOnly && row && !row.classList.contains("priority-row") && !row.contains(event.relatedTarget)) {
      row.hidden = true;
    }
  });
  $("priority-filter").addEventListener("click", () => {
    priorityOnly = !priorityOnly;
    renderRowStatus();
  });
  $("confirm-table").addEventListener("click", () => {
    if (recordsFor(activeTable).some((row) => row.status === "invalid")) return;
    state.review[activeTable] = true;
    for (const row of state.rows) if (row.table === activeTable) row.confirmed = true;
    update();
    save();
  });
  $("title").addEventListener("input", ({target}) => {state.title = target.value; save();});
  $("open-settings").addEventListener("click", () => $("settings-dialog").showModal());
  $("close-settings").addEventListener("click", () => $("settings-dialog").close());
  $("scoring-format").addEventListener("change", ({target}) => {state.format = target.value; update(); save();});
  $("mode").addEventListener("change", ({target}) => {
    state.mode = target.value;
    $("threshold-status").hidden = true;
    update();
    save();
  });
  $("trim-threshold").addEventListener("change", ({target}) => {
    const threshold = Number(target.value);
    const status = $("threshold-status");
    if (!Number.isSafeInteger(threshold) || threshold < 3) {
      target.value = state.trimThreshold;
      status.textContent = "请输入 3 或更大的整数。";
      status.hidden = false;
      return;
    }
    status.hidden = true;
    state.trimThreshold = threshold;
    update();
    save();
  });
  $("pbn-file").addEventListener("change", async ({target}) => {
    const [file] = target.files;
    target.value = "";
    if (!file) return;
    const draft = state;
    const request = ++pbnFileRequest;
    try {
      if (file.size > maxPbnBytes) throw new Error("PBN 文件超过 256 KB。");
      const text = await file.text();
      if (draft !== state || request !== pbnFileRequest) return;
      if (!text.trim()) throw new Error("PBN 文件为空。");
      const parsed = state.pbnText === text ? readPbn(text) : parsePbn(text);
      if (parsed.error || !parsed.deals) throw new Error(parsed.error || "读取 PBN 失败。");
      pbnCache = parsed;
      state.pbnText = text;
      state.pbnName = limitString(file.name, 200);
      update();
      save();
    } catch (error) {
      if (draft === state && request === pbnFileRequest) $("pbn-status").textContent = error.message;
    }
  });
  $("remove-pbn").addEventListener("click", () => {
    pbnFileRequest += 1;
    state.pbnText = "";
    state.pbnName = "";
    update();
    save();
  });

  for (const [control, key, max] of [["table-count", "tableCount", 8], ["board-count", "boardCount", 24]]) {
    $(control).addEventListener("change", ({target}) => {
      const count = Number(target.value);
      if (!Number.isInteger(count) || count < 1 || count > max) {
        target.value = state[key];
        notice("请输入 1 到 " + max + " 之间的整数。");
        return;
      }
      if (count === state[key]) return;
      const removes = count < state[key] && (state.rows.some((row) =>
        row[key === "tableCount" ? "table" : "board"] > count)
        || (key === "tableCount" && Object.keys(state.photos).some((table) => Number(table) > count)));
      if (removes && !confirm("缩小范围会删除超出范围的录入内容。确定继续？")) {
        target.value = state[key];
        return;
      }
      state[key] = count;
      state.rows = state.rows.filter((row) => row.board <= state.boardCount && row.table <= state.tableCount);
      if (key === "tableCount") {
        for (const table of Object.keys(state.review).concat(Object.keys(state.photos), Object.keys(state.roster))) {
          if (Number(table) > count) {delete state.roster[table]; delete state.photos[table]; delete state.review[table];}
        }
      } else {
        for (const table of sequence(state.tableCount)) {
          discardSpecialistForTable(table);
          resetReview(table);
          if (state.photos[table]) {
            state.photos[table].recognized = false;
            delete state.photos[table].alignmentMode;
          }
        }
      }
      activeTable = Math.min(activeTable, state.tableCount);
      render();
      save();
    });
  }

  function detachShared() {
    clearTimeout(syncTimer);
    shareId = null;
    revision = 0;
    shareConflict = false;
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  }

  $("new-session").addEventListener("click", () => {
    if (ocrBatch) return;
    if ((state.rows.length || state.title || Object.keys(state.photos).length)
      && !confirm("新建会清空当前页面。确定使用新的场次？")) return;
    detachShared();
    state = blankState();
    $("batch-progress").hidden = true;
    activeTable = 1;
    render();
    save();
    $("title").focus();
  });
  $("save-draft").addEventListener("click", () => {
    download(new Blob([JSON.stringify(state)], {type: "application/json"}), filename() + "-草稿.json");
  });
  $("load-draft").addEventListener("change", async ({target}) => {
    const file = target.files[0];
    target.value = "";
    if (!file || ocrBatch) return;
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error("草稿文件超过 8 MB。");
      const replacement = readDraft(JSON.parse(await file.text()));
      if (ocrBatch) return;
      if ((state.rows.length || state.title) && !confirm("用打开的文件替换当前草稿？")) return;
      detachShared();
      state = replacement;
      $("batch-progress").hidden = true;
      activeTable = 1;
      render();
      save();
      notice("草稿已打开。");
    } catch (error) { notice(error.message); }
  });

  async function loadShared(id) {
    try {
      const response = await fetch("/api/drafts/" + id, {cache: "no-store"});
      if (!response.ok) throw new Error("当前主机无法打开这份共享草稿。");
      const body = await response.json();
      state = readDraft(body.draft);
      shareId = id;
      revision = body.revision;
      shareConflict = false;
      activeTable = 1;
      render();
      saveLocal();
      $("save-status").textContent = "共享草稿已打开。";
    } catch (error) { notice(error.message); }
  }

  $("share-draft").addEventListener("click", async () => {
    if (shareConflict) return notice("请先下载本机草稿备份，再刷新共享链接获取最新版本。");
    if (!shareId) {
      shareId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        (byte) => byte.toString(16).padStart(2, "0")).join("");
      revision = 0;
    }
    await saveShared();
    if (!revision) {shareId = null; saveLocal(); return notice("共享草稿未保存，请重试。");}
    const endpoint = capabilities.lanUrls?.[0] && ["localhost", "127.0.0.1"].includes(location.hostname)
      ? capabilities.lanUrls[0] : location.origin + location.pathname;
    const url = new URL(endpoint, location.href);
    url.hash = "draft=" + shareId;
    history.replaceState(null, "", "#draft=" + shareId);
    $("share-link").value = url.href;
    $("share-status").textContent = "";
    $("share-dialog").showModal();
  });
  $("close-share").addEventListener("click", () => $("share-dialog").close());
  $("copy-share").addEventListener("click", async () => {
    const link = $("share-link");
    try {
      await navigator.clipboard.writeText(link.value);
      $("share-status").textContent = "链接已复制。";
    } catch {
      link.focus();
      link.select();
      $("share-status").textContent = "请复制已选中的链接。";
    }
  });

  function imageLoaded(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("无法读取这张照片。可另选 JPG 或 PNG。"));
      image.src = url;
    });
  }

  function rotatedPhoto(image, turns) {
    const canvas = document.createElement("canvas");
    canvas.width = turns % 2 ? image.height : image.width;
    canvas.height = turns % 2 ? image.width : image.height;
    const context = canvas.getContext("2d");
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(turns * Math.PI / 2);
    context.drawImage(image, -image.width / 2, -image.height / 2);
    return canvas;
  }

  async function locateScoreGrid(image, boardCount) {
    if (boardCount !== 24) return null;
    const rotations = image.width > image.height ? [1, 3] : [0, 2];
    const views = rotations.map(turns => ({turns, oriented: turns ? rotatedPhoto(image, turns) : image}));
    // Verify both possible portrait orientations with existing geometry first.
    // Only unsuccessful geometry invokes learned fallbacks; robust crop training
    // remains a supplemental model after the original learned model.
    for (const mode of ["geometry", "original", "robust"]) {
      for (const {turns, oriented} of views) {
        const found = await globalThis.BridgeOcr.suggestCorners(oriented, boardCount, {mode});
        if (found) return {corners: found.corners, pixels: oriented, rotated: turns !== 0, mode};
      }
    }
    return null;
  }

  function encodePhoto(canvas) {
    let data = canvas.toDataURL("image/jpeg", .77);
    if (data.length > 870000) data = canvas.toDataURL("image/jpeg", .61);
    if (data.length > 940000) data = canvas.toDataURL("image/jpeg", .44);
    if (data.length > 940000) {
      const smaller = document.createElement("canvas");
      smaller.width = Math.round(canvas.width * .76);
      smaller.height = Math.round(canvas.height * .76);
      smaller.getContext("2d").drawImage(canvas, 0, 0, smaller.width, smaller.height);
      data = smaller.toDataURL("image/jpeg", .64);
    }
    return data;
  }

  async function preparePhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = await imageLoaded(url);
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 2350 / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas;
    } finally { URL.revokeObjectURL(url); }
  }

  function hasScores(table) {
    return state.rows.some((row) => row.table === table && Object.keys(fields).some((field) => row[field]));
  }

  function hasPhotoRange(photo) {
    return Boolean(photo.placement) || photo.corners.some(({x, y}, index) =>
      x !== initialCorners[index].x || y !== initialCorners[index].y);
  }

  function updatePhotoControls() {
    const working = Boolean(ocrBatch);
    for (const id of ["take-photo", "choose-photo", "table-count", "board-count", "new-session", "load-draft", "open-photo"]) {
      $(id).disabled = working;
    }
    if (ocrBatch?.pending.has(activeTable)) $("confirm-table").disabled = true;
    document.querySelectorAll("#rows [data-field]").forEach((input) => {
      input.disabled = Boolean(ocrBatch?.pending.has(activeTable));
    });
  }

  function flagLearnedAlignmentScoreConflicts(photo, rows) {
    if (photo.placement !== "auto" || !["original", "robust"].includes(photo.alignmentMode)) return;
    for (const row of rows) {
      const confidence = Math.max(row.confidence?.ns ?? 0, row.confidence?.ew ?? 0);
      if (!Number.isFinite(confidence) || confidence < 85 || !/^[+-]?\d+$/.test(row.writtenScore || "")) continue;
      const calculated = scoring.validateRow(row).score;
      const written = Number(row.writtenScore);
      if (calculated === null || !Number.isSafeInteger(written) || calculated === written) continue;
      const warning = `专项定位后，手写南北分 ${written} 与定约换算分 ${calculated} 不一致，请核对原图。`;
      row.ocrWarnings ||= [];
      if (!row.ocrWarnings.includes(warning)) row.ocrWarnings.push(warning);
    }
  }

  function storeOcrRows(table, photo, rows) {
    flagLearnedAlignmentScoreConflicts(photo, rows);
    state.rows = state.rows.filter((row) => row.table !== table).concat(rows);
    photo.recognized = true;
    delete photo.issue;
    resetReview(table);
  }

  async function attachPhotos(files) {
    if (!files.length || ocrBatch || ocrBusy) return;
    const base = activeTable;
    const list = files.slice(0, 9 - base);
    const tables = list.map((_, index) => base + index);
    const occupied = tables.filter((table) => state.photos[table] || state.review[table] || hasScores(table));
    if (occupied.length && !confirm(`第 ${occupied.join("、")} 桌已有照片或成绩，继续上传并重新预填这些桌吗？`)) return;
    const draft = state;
    const count = draft.boardCount;
    const status = $("batch-progress");
    const failed = [];
    const singleModel = [];
    const specialistUnavailable = [];
    let recognized = 0;
    ocrBatch = {pending: new Set(tables)};
    updatePhotoControls();
    status.hidden = false;
    try {
      for (const [index, file] of list.entries()) {
        const table = tables[index];
        const prefix = `${index + 1}/${list.length} 张 · 第 ${table} 桌 · `;
        let photo;
        let rows;
        try {
          status.textContent = prefix + "正在读取照片…";
          const pixels = await preparePhoto(file);
          photo = {data: encodePhoto(pixels), name: file.name, corners: cloneCorners()};
          status.textContent = prefix + "正在定位成绩栏并核对牌号…";
          const found = await locateScoreGrid(pixels, count);
          if (!found) {
            photo.issue = count === 24 ? "自动定位未能确认牌号，请在照片编辑中调整范围。"
              : "请在照片编辑中框选该场次的成绩行。";
          } else {
            photo.corners = found.corners;
            photo.placement = "auto";
            photo.alignmentMode = found.mode;
            if (found.rotated) photo.data = encodePhoto(found.pixels);
            const output = await globalThis.BridgeOcr.recognizeTable(found.pixels, photo.corners, {
              boardCount: count, table,
              onProgress: ({message}) => {if (message) status.textContent = prefix + message;},
            });
            if (globalThis.BridgeOcr.likelyRowShift(output.rows)) {
              photo.issue = "多副手写分更符合相邻牌号的局况，疑似错行。请打开照片编辑，核对第一副和末副边框。";
            } else if (hasScores(table) && !output.rows.some((row) => Object.keys(fields).some((field) => row[field]))) {
              photo.issue = "识别结果为空，已保留原成绩。请核对照片范围后重试。";
            } else {
              rows = output.rows;
              if (output.secondUnavailable) singleModel.push(table);
              else if (output.specialistUnavailable) specialistUnavailable.push(table);
            }
          }
        } catch (error) {
          if (photo) photo.issue = "自动识别未完成，请打开照片编辑重试。";
          console.warn(error);
        }
        if (state !== draft) return;
        if (photo) {
          state.photos[table] = photo;
          state.tableCount = Math.max(state.tableCount, table);
          $("table-count").value = state.tableCount;
          if (rows) storeOcrRows(table, photo, rows);
          else {
            discardSpecialistForTable(table);
            resetReview(table);
          }
          save();
        }
        if (rows) recognized++;
        else failed.push({table, attached: Boolean(photo)});
        ocrBatch.pending.delete(table);
        if (table === activeTable) renderRows();
        update();
      }
      const adjust = failed.filter(({attached}) => attached).map(({table}) => table);
      const unreadable = failed.filter(({attached}) => !attached).map(({table}) => table);
      status.textContent = `${recognized}/${list.length} 张已预填。`
        + (adjust.length ? `第 ${adjust.join("、")} 桌请打开照片编辑。` : "")
        + (unreadable.length ? `第 ${unreadable.join("、")} 桌照片无法读取。` : "")
        + (singleModel.length ? `第 ${singleModel.join("、")} 桌第二个模型未加载，已提高复核要求。` : "")
        + (specialistUnavailable.length ? `第 ${specialistUnavailable.join("、")} 桌专项模型未加载，已沿用双模型核验。` : "")
        + (list.length !== files.length ? `超过第 8 桌的 ${files.length - list.length} 张照片未载入。` : "");
      if (!failed.length) status.textContent += "请逐桌核验。";
    } finally {
      ocrBatch = null;
      if (state !== draft) status.hidden = true;
      update();
    }
  }
  for (const id of ["take-photo", "choose-photo"]) {
    $(id).addEventListener("change", ({target}) => {
      const files = Array.from(target.files);
      target.value = "";
      void attachPhotos(files);
    });
  }

  const photoEditor = globalThis.BridgePhotoEditor.create({
    viewport: $("photo-viewport"), frame: $("photo-frame"), image: $("photo-image"), polygon: $("photo-quad"),
    guides: $("photo-guides"), loupe: $("photo-loupe"), handles: [...document.querySelectorAll("[data-corner]")],
    snap: $("photo-snap"), zoom: $("photo-zoom"), overview: $("photo-overview"), region: $("photo-region"),
    zoomIn: $("photo-plus"), zoomOut: $("photo-minus"), focus: [...document.querySelectorAll("[data-corner-focus]")],
  }, {
    corners: () => state.photos[activeTable]?.corners,
    editable: () => !ocrBusy && !ocrBatch && $("photo-dialog").open,
    move: (index, point) => {
      const photo = state.photos[activeTable];
      photo.corners[index] = point;
      photo.placement = "manual";
      delete photo.alignmentMode;
      if (discardSpecialistForTable(activeTable)) renderRowStatus();
    },
    commit: save,
  });

  async function locatePhotoGrid() {
    const photo = state.photos[activeTable];
    if (!photo || !globalThis.BridgePhotoGrid || ocrBusy || ocrBatch) return;
    const request = ++gridRequest;
    const imageData = photo.data;
    const boardCount = state.boardCount;
    const originalCorners = JSON.stringify(photo.corners);
    const isCurrent = () => request === gridRequest && $("photo-dialog").open
      && photo === state.photos[activeTable] && photo.data === imageData && state.boardCount === boardCount
      && JSON.stringify(photo.corners) === originalCorners;
    const locate = $("find-grid");
    const run = $("run-ocr");
    const progress = $("ocr-progress");
    const locatingMessage = "正在定位成绩栏并核对牌号…";
    locate.disabled = true;
    run.disabled = true;
    progress.textContent = locatingMessage;
    try {
      const image = await imageLoaded(imageData);
      if (!isCurrent()) return;
      const found = await locateScoreGrid(image, boardCount);
      if (!isCurrent()) return;
      if (found) {
        photo.corners = found.corners;
        photo.placement = "auto";
        photo.alignmentMode = found.mode;
        if (found.rotated) photo.data = encodePhoto(found.pixels);
        if (discardSpecialistForTable(activeTable)) renderRowStatus();
        photoEditor.show(photo.data);
        save();
        progress.textContent = "已定位并核对牌号，请确认四角覆盖成绩区。";
      } else {
        progress.textContent = "未能确认成绩区，请调整四角。";
      }
    } catch (error) {
      if (isCurrent()) progress.textContent = "自动定位未完成，请手动对准四角。";
      console.warn(error);
    } finally {
      if (request === gridRequest) {
        if (progress.textContent === locatingMessage) progress.textContent = "请确认四角覆盖成绩区。";
        locate.disabled = false;
        run.disabled = false;
      }
    }
  }

  function openPhoto() {
    const photo = state.photos[activeTable];
    if (!photo || ocrBatch) return;
    $("photo-title").textContent = "第 " + activeTable + " 桌纸表";
    $("photo-step").textContent = `框住 1–${state.boardCount} 副，从定约左边到东西分右边。`;
    $("ocr-progress").textContent = photo.issue || "";
    $("find-grid").disabled = state.boardCount !== 24;
    if (!$("photo-dialog").open) $("photo-dialog").showModal();
    photoEditor.show(photo.data);
  }

  $("open-photo").addEventListener("click", openPhoto);
  $("find-grid").addEventListener("click", () => void locatePhotoGrid());
  $("close-photo").addEventListener("click", () => {if (!ocrBusy) $("photo-dialog").close();});
  $("photo-dialog").addEventListener("cancel", (event) => {if (ocrBusy) event.preventDefault();});
  $("close-row-photo").addEventListener("click", () => $("row-dialog").close());
  $("reset-corners").addEventListener("click", () => {
    state.photos[activeTable].corners = cloneCorners();
    state.photos[activeTable].placement = undefined;
    delete state.photos[activeTable].alignmentMode;
    state.photos[activeTable].recognized = false;
    if (discardSpecialistForTable(activeTable)) renderRowStatus();
    photoEditor.fit();
    save();
  });
  $("save-grid").addEventListener("click", async () => {
    const photo = state.photos[activeTable];
    try {
      if (!hasPhotoRange(photo)) throw new Error("请先调整成绩区四角，或点击自动定位。");
      const image = await imageLoaded(photo.data);
      globalThis.BridgeOcr.cropBoard(image, photo.corners, state.boardCount, 1);
      photo.recognized = true;
      delete photo.issue;
      $("photo-dialog").close();
      update();
      save();
      void viewRowImage(1);
    } catch (error) { $("ocr-progress").textContent = error.message; }
  });
  $("rotate-photo").addEventListener("click", async () => {
    try {
      const photo = state.photos[activeTable];
      const image = await imageLoaded(photo.data);
      photo.data = encodePhoto(rotatedPhoto(image, 1));
      photo.corners = cloneCorners();
      photo.placement = undefined;
      delete photo.alignmentMode;
      photo.recognized = false;
      if (discardSpecialistForTable(activeTable)) renderRowStatus();
      openPhoto();
      save();
    } catch (error) { notice(error.message); }
  });

  async function viewRowImage(board) {
    try {
      const table = activeTable;
      const photo = state.photos[table];
      if (!photo || ocrBatch?.pending.has(table)) return;
      sourceBoard = board;
      const {vulnerability} = scoring.boardInfo(board);
      $("row-photo-title").textContent = `第 ${activeTable} 桌 · 第 ${board} 副 · ${vulnerabilityNames[vulnerability]}`;
      const row = rowAt(activeTable, board) || {};
      let imageSource = photo.data;
      if (photo.recognized && globalThis.BridgeOcr) {
        const image = await imageLoaded(photo.data);
        const crop = globalThis.BridgeOcr.cropBoard(image, photo.corners, state.boardCount, board);
        imageSource = crop.toDataURL("image/jpeg", .9);
      }
      if (sourceBoard !== board || activeTable !== table || state.photos[table] !== photo) return;
      $("row-photo-image").src = imageSource;
      $("row-photo-fields").innerHTML = Object.entries(fields).map(([field, label]) => {
        if (field === "declarer") {
          return '<label>' + label + '<select data-field="' + field + '">'
            + [["", "—"], ...directions].map(([direction, name]) => '<option value="' + direction
              + '"' + ((row[field] || "") === direction ? " selected" : "") + ">" + name + "</option>").join("")
            + "</select></label>";
        }
        return '<label>' + label + '<input maxlength="24" autocomplete="off" spellcheck="false" data-field="'
          + field + '" value="' + escape(row[field]) + '"></label>';
      }).join("");
      updatePhotoScore();
      $("previous-row").disabled = board <= 1;
      $("next-row").disabled = board >= state.boardCount;
      if (!$("row-dialog").open) $("row-dialog").showModal();
    } catch (error) { notice(error.message); }
  }
  function updatePhotoScore() {
    const entry = recordsFor(activeTable)[sourceBoard - 1];
    const row = rowAt(activeTable, sourceBoard);
    const {priority, details} = reviewMessages(entry, row);
    $("row-photo-text").textContent = priority.join(" ");
    $("row-photo-details").hidden = !details.length;
    $("row-photo-details-text").textContent = details.join(" ");
    $("row-photo-score").textContent = "南北净分 " + scoreText(entry.score);
  }
  $("row-photo-fields").addEventListener("input", ({target}) => {
    if (!target.dataset.field) return;
    const row = rowAt(activeTable, sourceBoard, true);
    editScoreField(row, target.dataset.field, target.value);
    resetReview(activeTable);
    update();
    renderRows();
    renderRowStatus();
    updatePhotoScore();
    save();
  });
  $("previous-row").addEventListener("click", () => void viewRowImage(sourceBoard - 1));
  $("next-row").addEventListener("click", () => void viewRowImage(sourceBoard + 1));

  $("run-ocr").addEventListener("click", async () => {
    const photo = state.photos[activeTable];
    if (!photo || !globalThis.BridgeOcr || ocrBusy || ocrBatch) return;
    if (!hasPhotoRange(photo)) {
      $("ocr-progress").textContent = "请先调整成绩区四角，或点击自动定位。";
      return;
    }
    const table = activeTable;
    const existing = hasScores(table);
    if (existing && !confirm("用本次识别结果重新预填这桌成绩？")) return;
    ocrBusy = true;
    const buttons = ["run-ocr", "close-photo", "rotate-photo", "find-grid", "reset-corners", "save-grid"].map($);
    buttons.forEach((button) => {button.disabled = true;});
    $("ocr-progress").textContent = "正在准备识别。";
    try {
      const image = await imageLoaded(photo.data);
      const found = await globalThis.BridgeOcr.recognizeTable(image, photo.corners, {
        boardCount: state.boardCount, table,
        onProgress: ({message}) => {if (message) $("ocr-progress").textContent = message;},
      });
      if (existing && !found.rows.some((row) => Object.keys(fields).some((field) => row[field]))) {
        $("ocr-progress").textContent = "识别结果为空，已保留原成绩。请核对照片范围。";
        return;
      }
      storeOcrRows(table, photo, found.rows);
      $("photo-dialog").close();
      renderRows();
      update();
      save();
      notice(found.secondUnavailable
        ? "识别预填完成。第二个模型未加载，已提高复核要求。请对照原图核验。"
        : found.specialistUnavailable
        ? "识别预填完成。专项模型未加载，已沿用双模型核验，请对照原图核验。"
        : "识别预填完成。请对照原图核验成绩、空行和姓名。");
    } catch (error) {
      $("ocr-progress").textContent = error.message + " 可以调整角点后重试，或返回手动录入。";
    } finally {
      ocrBusy = false;
      buttons.forEach((button) => {button.disabled = false;});
      $("find-grid").disabled = state.boardCount !== 24;
    }
  });

  function nativePayload() {
    const roster = sequence(state.tableCount).map((table) => directions
      .map(([direction]) => state.roster[table]?.[direction] || ""));
    const scores = sequence(state.tableCount).map((table) => recordsFor(table).map((record) => {
      if (record.score === null) return null;
      const contract = scoring.parseContract(record.contract);
      if (contract.pass) return [null, "AP", null, null, null, null];
      const doubling = {1: null, 2: "x", 4: "xx"}[contract.multiplier];
      return [record.declarer, contract.level, contract.strain, doubling, record.lead || null,
        scoring.parseResult(record.result).differential];
    }));
    return {roster, scores, format: state.format, mode: state.mode, trimThreshold: state.trimThreshold, title: state.title};
  }

  async function exportFile(kind) {
    if (!result.canExport || sequence(state.tableCount).some((table) => !state.review[table]) || downloading) return;
    const session = {...state};
    const calculated = result;
    const name = filename();
    downloading = true;
    update();
    notice("正在生成成绩文件。");
    try {
      if (kind === "native") {
        const payload = nativePayload();
        const advanced = payload.format === "mp" || payload.mode === "trim";
        const response = await fetch(advanced ? "/api/export-workbook" : "/api/export", {
          method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || body.message || "原版计分表导出失败。");
        }
        if (advanced) {
          if (!globalThis.BridgeReports || !globalThis.BridgeArchive) throw new Error("导出组件未加载，请刷新页面。");
          const summary = await globalThis.BridgeReports.create(session, calculated, "datum");
          const comparison = await globalThis.BridgeReports.create(session, calculated, "comparison");
          const parts = globalThis.BridgeArchive.zipParts([
            ["scores.xls", new Uint8Array(await response.arrayBuffer())],
            [payload.format === "mp" ? "mp.pdf" : "datum.pdf", new Uint8Array(await summary.arrayBuffer())],
            ["board-comparison.pdf", new Uint8Array(await comparison.arrayBuffer())],
          ]);
          download(new Blob(parts, {type: "application/zip"}), name + "-成绩.zip");
        } else {
          download(await response.blob(), name + "-成绩.zip");
        }
      } else {
        if (!globalThis.BridgeReports) throw new Error("PDF 组件未能加载，请刷新页面。");
        const blob = await globalThis.BridgeReports.create(session, calculated, kind);
        const suffix = kind === "datum" ? (session.format === "mp" ? "-逐副MP.pdf" : "-Datum.pdf") : "-逐副对比.pdf";
        download(blob, name + suffix);
      }
      notice("成果已生成。");
    } catch (error) { notice(error.message); }
    finally { downloading = false; update(); }
  }

  $("export-native").addEventListener("click", () => void exportFile("native"));
  $("export-datum").addEventListener("click", () => void exportFile("datum"));
  $("export-comparison").addEventListener("click", () => void exportFile("comparison"));

  async function initialize() {
    try {
      const saved = JSON.parse(localStorage.getItem(localKey));
      if (saved) state = readDraft(saved.draft);
    } catch {}
    render();
    if (location.protocol === "file:") {
      $("native-status").textContent = "请通过启动器打开以使用照片识别、共享草稿和导出。";
      return;
    }
    try {
      const response = await fetch("/api/health", {cache: "no-store"});
      if (response.ok) capabilities = await response.json();
    } catch {}
    const shared = /^#draft=([a-f0-9]{32})$/i.exec(location.hash);
    if (shared && capabilities.sharedDrafts) await loadShared(shared[1]);
    update();
  }

  void initialize();
})();
