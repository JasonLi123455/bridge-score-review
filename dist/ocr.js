(function installBridgeOcr(root) {
  "use strict";

  const assetDirectory = typeof document === "undefined" ? null : new URL("./vendor/", document.currentScript?.src || location.href);
  const columns = [
    { name: "contract", label: "定约", inkThreshold: 0.005 },
    { name: "declarer", label: "庄家", inkThreshold: 0.005 },
    { name: "lead", label: "首攻", inkThreshold: 0.007 },
    { name: "result", label: "结果", inkThreshold: 0.005 },
    { name: "ns", label: "南北分", inkThreshold: 0.008 },
    { name: "ew", label: "东西分", inkThreshold: 0.008 },
  ];
  const columnWidth = 144;
  const maxSourceDimension = 2800;
  const minConfidentWord = 70;
  const unclearBlankRow = "这一行疑似记录了成绩，请确认是否打过。";

  function canvasOfSize(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function outlineFrom(corners) {
    const outline = Array.isArray(corners)
      ? corners
      : [corners?.topLeft, corners?.topRight, corners?.bottomRight, corners?.bottomLeft];
    if (outline.length !== 4 || outline.some((corner) => !corner
      || !Number.isFinite(corner.x) || !Number.isFinite(corner.y)
      || corner.x < 0 || corner.x > 1 || corner.y < 0 || corner.y > 1)) {
      throw new Error("请把四个定位点移到照片内的表格四角。");
    }
    for (let index = 0; index < 4; index += 1) {
      const a = outline[index];
      const b = outline[(index + 1) % 4];
      const c = outline[(index + 2) % 4];
      const turn = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (turn < 0.002) throw new Error("请依次标记表格左上、右上、右下、左下四角。");
    }
    return outline;
  }

  function projectionFor(outline) {
    const [a, b, c, d] = outline;
    const skewX = a.x - b.x + c.x - d.x;
    const skewY = a.y - b.y + c.y - d.y;
    const dx1 = b.x - c.x;
    const dx2 = d.x - c.x;
    const dy1 = b.y - c.y;
    const dy2 = d.y - c.y;
    const determinant = dx1 * dy2 - dx2 * dy1;
    const g = (skewX * dy2 - dx2 * skewY) / determinant;
    const h = (dx1 * skewY - skewX * dy1) / determinant;
    return {
      xConstant: a.x,
      xU: b.x - a.x + g * b.x,
      xV: d.x - a.x + h * d.x,
      yConstant: a.y,
      yU: b.y - a.y + g * b.y,
      yV: d.y - a.y + h * d.y,
      g,
      h,
    };
  }

  function project(source, width, height, outline, startV, endV, outputWidth, outputHeight) {
    const map = projectionFor(outline);
    const canvas = canvasOfSize(outputWidth, outputHeight);
    const context = canvas.getContext("2d");
    const output = context.createImageData(outputWidth, outputHeight);
    let index = 0;
    for (let y = 0; y < outputHeight; y += 1) {
      const v = startV + (endV - startV) * (y + 0.5) / outputHeight;
      const xBase = map.xConstant + map.xV * v;
      const yBase = map.yConstant + map.yV * v;
      const divisorBase = 1 + map.h * v;
      for (let x = 0; x < outputWidth; x += 1) {
        const u = (x + 0.5) / outputWidth;
        const divisor = divisorBase + map.g * u;
        const sourceX = Math.max(0, Math.min(width - 1, (xBase + map.xU * u) / divisor * (width - 1)));
        const sourceY = Math.max(0, Math.min(height - 1, (yBase + map.yU * u) / divisor * (height - 1)));
        const left = Math.floor(sourceX);
        const top = Math.floor(sourceY);
        const right = Math.min(left + 1, width - 1);
        const bottom = Math.min(top + 1, height - 1);
        const dx = sourceX - left;
        const dy = sourceY - top;
        const upperLeft = (top * width + left) * 4;
        const upperRight = (top * width + right) * 4;
        const lowerLeft = (bottom * width + left) * 4;
        const lowerRight = (bottom * width + right) * 4;
        for (let channel = 0; channel < 3; channel += 1) {
          const upper = source[upperLeft + channel] * (1 - dx) + source[upperRight + channel] * dx;
          const lower = source[lowerLeft + channel] * (1 - dx) + source[lowerRight + channel] * dx;
          output.data[index + channel] = upper * (1 - dy) + lower * dy;
        }
        output.data[index + 3] = 255;
        index += 4;
      }
    }
    context.putImageData(output, 0, 0);
    return canvas;
  }

  function sourcePixels(image) {
    const originalWidth = image.naturalWidth || image.width;
    const originalHeight = image.naturalHeight || image.height;
    if (!originalWidth || !originalHeight) throw new Error("照片还未读取完成。");
    const scale = Math.min(1, maxSourceDimension / Math.max(originalWidth, originalHeight));
    const width = Math.max(1, Math.round(originalWidth * scale));
    const height = Math.max(1, Math.round(originalHeight * scale));
    const canvas = canvasOfSize(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.fillStyle = "white";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const source = context.getImageData(0, 0, width, height).data;
    return { source, width, height };
  }

  function checkBoardCount(boardCount) {
    if (!Number.isSafeInteger(boardCount) || boardCount < 1 || boardCount > 100) {
      throw new Error("每张照片应有 1 至 100 行对应的牌副。");
    }
  }

  function rectifyGrid(image, corners, boardCount) {
    checkBoardCount(boardCount);
    const outline = outlineFrom(corners);
    const { source, width, height } = sourcePixels(image);
    const rowHeight = Math.min(74, Math.floor(3900 / boardCount));
    return project(source, width, height, outline, 0, 1, columnWidth * columns.length, boardCount * rowHeight);
  }

  function cropBoard(image, corners, boardCount, board) {
    checkBoardCount(boardCount);
    if (!Number.isSafeInteger(board) || board < 1 || board > boardCount) {
      throw new Error("牌号超出照片表格的范围。");
    }
    const outline = outlineFrom(corners);
    const { source, width, height } = sourcePixels(image);
    return project(source, width, height, outline, (board - 1) / boardCount, board / boardCount,
      columnWidth * columns.length, 100);
  }

  function scoreText(raw, warnings) {
    const { ns, ew } = raw;
    if (!ns && !ew) return "";
    if (ns && ew) {
      warnings.push("南北分和东西分都有识别内容，请核对得分。");
      return "";
    }
    const value = ns || ew;
    if (!/^[+-]?\d+$/.test(value) || Number(value) % 10 !== 0) {
      warnings.push("手写得分未能判定，请核对原图。");
      return "";
    }
    const score = Number(value);
    return score === 0 ? "0" : String(ns ? score : -score);
  }

  function candidateRow(board, table, readings) {
    const raw = {};
    const confidence = {};
    const ocrWarnings = [];
    const ocrDetails = [];
    for (const field of columns) {
      const entry = readings[field.name][board - 1];
      raw[field.name] = entry.value;
      confidence[field.name] = entry.confidence;
      if (entry.value && entry.confidence < minConfidentWord) {
        ocrDetails.push(`${field.label}字迹不清。`);
      } else if (!entry.value && entry.ink >= field.inkThreshold) {
        ocrDetails.push(`${field.label}栏有疑似字迹。`);
      }
    }

    const scoring = root.BridgeScoring;
    const contract = scoring.parseContract(raw.contract)?.code ?? raw.contract;
    const pass = contract === "AP" && confidence.contract >= 74;
    const declarer = pass && confidence.declarer < 60 ? "" : raw.declarer;
    const lead = pass && confidence.lead < 60 ? "" : scoring.parseLead(raw.lead) ?? raw.lead;
    const result = pass && confidence.result < 60 ? "" : scoring.parseResult(raw.result)?.code ?? raw.result;
    const writtenScore = scoreText(raw, ocrDetails);
    const scoreConfidence = writtenScore ? (raw.ns ? confidence.ns : confidence.ew) ?? 0 : 0;
    const weakCore = columns.slice(0, 4).filter(({name}) => name !== "lead"
      && raw[name] && confidence[name] < 62);
    const calculated = scoring.scoreDuplicate(board, contract, declarer, result);
    const conflict = writtenScore !== "" && calculated !== null && calculated !== Number(writtenScore);
    const comparableScore = conflict && weakCore.length && scoreConfidence >= 70
      && Array.from({length: 20}, (_, index) => index - 13).some((difference) =>
        scoring.scoreDuplicate(board, contract, declarer, difference > 0 ? `+${difference}` : String(difference))
          === Number(writtenScore));
    const weakDirection = weakCore.some(({name}) => name === "declarer");
    const weakHighBid = /(^[67]|X$)/.test(contract) && weakCore.some(({name}) => name === "contract");
    const usedScore = readings.result[board - 1].assisted;
    if (readings.contract[board - 1].reversed) ocrDetails.push("按字迹格式读入了互换栏位的定约与庄家。");
    if (usedScore) {
      ocrWarnings.push("结果读数参考了手写分，请核对结果栏。");
    } else if (conflict && weakCore.length && (scoreConfidence >= 86 || comparableScore)) {
      ocrWarnings.push(`手写分与定约换算冲突，请优先核对${weakCore.map(({label}) => label).join("、")}。`);
    } else if (calculated !== null && !pass && !writtenScore
      && (weakCore.length >= 2 || weakDirection || weakHighBid)) {
      ocrWarnings.push(`${weakCore.map(({label}) => label).join("、")}字迹不清，请对照原图。`);
    } else if (!contract && !declarer && !result && !lead && !writtenScore
      && ["contract", "declarer", "result"].filter((name) => readings[name][board - 1].ink >= .026).length >= 2) {
      ocrWarnings.push(unclearBlankRow);
    }
    return {
      table, board, contract, declarer, lead, result, writtenScore,
      confirmed: false, raw, confidence, ocrWarnings, ocrDetails, ocrScore: writtenScore,
    };
  }

  const paddleModule = assetDirectory && new URL("paddle/paddle-recognizer.mjs?v=7", assetDirectory).href;
  const secondModule = assetDirectory && new URL("paddle/secondary-recognizer.mjs?v=7", assetDirectory).href;
  const specialistModule = assetDirectory && new URL("specialist/specialist-recognizer.mjs?v=1", assetDirectory).href;

  function reframe(corners, rowOffset = 0, left = 0, right = 1) {
    const map = projectionFor(corners);
    return [[left, rowOffset], [right, rowOffset], [right, 1 + rowOffset], [left, 1 + rowOffset]].map(([u, v]) => {
      const scale = 1 + map.g * u + map.h * v;
      return {x: (map.xConstant + map.xU * u + map.xV * v) / scale,
        y: (map.yConstant + map.yU * u + map.yV * v) / scale};
    });
  }

  const alignmentModule = assetDirectory && new URL("alignment/alignment.mjs?v=1", assetDirectory).href;
  const alignmentGeometryCache = new WeakMap();

  async function suggestCorners(image, boardCount, {mode = "all"} = {}) {
    if (boardCount !== 24) return null;
    const grid = root.BridgePhotoGrid;
    let geometry = alignmentGeometryCache.get(image);
    if (!geometry) {
      geometry = {location: grid.locate(image, boardCount), alternatives: null, bitmap: null};
      alignmentGeometryCache.set(image, geometry);
    }
    const location = geometry.location;
    const alternatives = () => geometry.alternatives ??= grid.alternateGrids(image, boardCount);
    const bitmap = () => geometry.bitmap ??= grid.alignmentBitmap(image);
    const {recognizeBridgeCrops} = await import(paddleModule);
    const {source, width, height} = sourcePixels(image);
    async function sample(areas, boards, inset = 0) {
      const items = areas.flatMap((area, index) => {
        const corners = inset ? reframe(area, 0, inset, 1 - inset) : area;
        return boards.map((board) => ({
          id: {index, board}, field: "ns",
          source: project(source, width, height, corners, (board - .93) / boardCount,
            (board - .07) / boardCount, 104, 68),
        }));
      });
      const read = await recognizeBridgeCrops(items, {variants:["raw"]});
      const byArea = areas.map(() => []);
      for (const {id: {index, board}, variants} of read) {
        const raw = variants.raw.text.trim();
        const number = Number(raw);
        if (/^\d{1,2}$/.test(raw) && number >= 1 && number <= boardCount) {
          byArea[index].push({board, shift: number - board});
        }
      }
      return byArea;
    }
    // A run of horizontal rules can start partway down the sheet and continue into the footer.
    // Read the printed board numbers before trusting any detected starting row.
    function realign(geometry, numbers, minimum) {
      const shifts = new Map();
      for (const {shift} of numbers) shifts.set(shift, (shifts.get(shift) ?? 0) + 1);
      const ranked = [...shifts.entries()].sort((a, b) => b[1] - a[1]);
      if (!ranked.length || ranked[0][1] < minimum || ranked[0][1] <= (ranked[1]?.[1] ?? 0)) return null;
      const adjusted = -ranked[0][0] / boardCount;
      const corners = reframe(geometry.corners, adjusted);
      if (corners.some(({x, y}) => x < 0 || x > 1 || y < 0 || y > 1)) return null;
      const numberCorners = reframe(geometry.numberCorners, adjusted);
      if (numberCorners.some(({x, y}) => x < 0 || x > 1 || y < 0 || y > 1)) return null;
      return {corners, numberCorners};
    }

    // Existing geometry remains the first choice. When the extended printed
    // form is visibly clipped, its score columns must also agree with the number lane.
    const legacySafe = (candidate) => !grid.possibleCroppedScoreGrid(candidate.corners)
      || grid.scoreGridEvidence(bitmap(), candidate.corners, candidate.numberCorners)?.pass;

    const tryGeometry = mode === "all" || mode === "geometry";
    if (tryGeometry && location) {
      const [observed] = await sample([location.numberCorners], [1, 4, 8, 11, 14, 17, 20, 23]);
      const fitted = realign(location, observed, 3);
      if (fitted) {
        const [check] = await sample([fitted.numberCorners], [1, 4, 9, 15, 20, 24]);
        if (check.length >= 3 && check.every(({shift}) => shift === 0)
          && check.some(({board}) => board <= 4) && check.some(({board}) => board >= 20)
          && legacySafe(fitted)) return {corners: fitted.corners};
      }
    }

    async function verifyCandidates(list, useModel) {
      for (let start = 0; start < list.length; start += 4) {
        const group = list.slice(start, start + 4);
        const evidence = await sample(group.map((candidate) => candidate.numberCorners), [2, 7, 12, 17, 22], .1);
        const candidates = group.map((candidate, index) => realign(candidate, evidence[index], 3)).filter(Boolean);
        if (!candidates.length) continue;
        const verified = await sample(candidates.map((candidate) => candidate.numberCorners), [1, 3, 7, 11, 15, 19, 22, 24], .1);
        const accepted = [];
        for (const [index, check] of verified.entries()) {
          const matching = check.filter(({shift}) => shift === 0);
          const candidate = candidates[index];
          if (matching.length >= 5 && check.length - matching.length <= 1
            && matching.some(({board}) => board <= 3) && matching.some(({board}) => board >= 22)) {
            if (!useModel && legacySafe(candidate)) return {corners: candidate.corners};
            if (useModel && grid.scoreGridEvidence(bitmap(), candidate.corners, candidate.numberCorners)?.pass) {
              accepted.push(candidate);
            }
          }
        }
        if (accepted.length) {
          const chosen = accepted[0].corners, scale = grid.scoreScale(chosen);
          // Multiple materially different score ranges passing the same number check
          // are ambiguous. Requiring manual placement is safer than choosing one.
          const ambiguous = accepted.slice(1).some(({corners}) => corners.some((point, index) =>
            Math.abs(point.x - chosen[index].x) / scale.col > .5 || Math.abs(point.y - chosen[index].y) / scale.row > .5));
          return ambiguous ? {ambiguous: true} : {corners: chosen};
        }
      }
      return null;
    }

    if (tryGeometry) {
      const found = await verifyCandidates(alternatives(), false);
      if (found || mode === "geometry") return found;
    }
    try {
      const {modelCandidates} = await import(alignmentModule);
      const kinds = mode === "all" ? ["original", "robust"] : [mode];
      const prior = [location, ...alternatives()].filter(Boolean);
      for (const kind of kinds) {
        if (kind !== "original" && kind !== "robust") continue;
        const candidates = await modelCandidates(image, prior, bitmap(), kind);
        const found = await verifyCandidates(candidates, true);
        if (found?.ambiguous) return null;
        if (found) return found;
      }
    } catch (error) {
      // The existing/manual workflow remains available if a model cannot load.
      console.warn("Alignment model fallback unavailable", error);
    }
    return null;
  }

  function normalizedInk(text) {
    return String(text ?? "").normalize("NFKC").replace(/\s/g, "").replace(/[.。]$/, "").toUpperCase();
  }

  function readLiteral(field, value) {
    const raw = normalizedInk(value);
    const scoring = root.BridgeScoring;
    if (field === "contract") {
      const normalized = raw.replace(/^INT(X{0,2})$/, "1NT$1").replace(/^([1-7])5(X{0,2})$/, "$1S$2");
      return scoring.parseContract(normalized)?.code || "";
    }
    if (field === "declarer") return /^[NESW]$/.test(raw) ? raw : "";
    if (field === "result") return scoring.parseResult(raw.replace(/^([+\-−])[IL|]$/, (_, sign) => sign + "1"))?.code || "";
    if (field === "lead") return scoring.parseLead(raw) || "";
    const numeric = raw.replace(/[−–—]/g, "-").replace(/^(\d{1,2}),(\d{3})$/, "$1$2");
    if (!/^[+-]?(?:0|[1-9]\d{0,3})$/.test(numeric) || (field === "ew" && Number(numeric) < 0) || Number(numeric) % 10 !== 0) return "";
    return String(Number(numeric));
  }

  function observation(field, reading) {
    if (!reading) return {value: "", confidence: null};
    const raw = normalizedInk(reading.text);
    const scoring = root.BridgeScoring;
    const top = reading.candidates[0];
    const runnerUp = reading.candidates[1];
    if (field === "ns" || field === "ew") {
      const value = readLiteral(field, raw);
      return {value, confidence: value ? reading.confidence * 100 : null};
    }
    if (field === "lead" && /^[CDHS]$/.test(raw)) {
      return {value: raw, confidence: 58};
    }
    if (!top || top.score < .003 && !raw) return {value: "", confidence: null};
    const rawCode = field === "contract" ? scoring.parseContract(raw)?.code
      : field === "lead" ? scoring.parseLead(raw)
      : field === "result" ? scoring.parseResult(raw)?.code
      : /^[NESW]$/.test(raw) ? raw : null;
    if (rawCode === "AP" && reading.confidence >= .7) return {value: "AP", confidence: 90};
    const agrees = rawCode === top.text;
    const distinct = top.score >= (runnerUp?.score ?? 0) * 2.4;
    const verified = agrees && reading.confidence >= .57 || top.score >= .60 && distinct;
    const confidence = verified ? 74 + 25 * Math.min(1, top.score)
      : 43 + 25 * Math.min(1, top.score);
    return {value: top.text, confidence};
  }

  const viewWeights = {raw: 1, gray: .92, wide: .82, second: 1.15};

  function rankInk(field, variants, alternate = false) {
    const alternatives = new Map();
    const viewLeaders = [];
    const candidatesFor = (value) => {
      if (!alternatives.has(value)) alternatives.set(value, {value, support: 0, literals: 0, strongest: 0, views: 0, peak: 0});
      return alternatives.get(value);
    };
    for (const [view, reading] of Object.entries(variants)) {
      const weight = (viewWeights[view] ?? 1) * (view === "raw" && field === "result" ? 1.45 : 1);
      const candidates = (alternate ? reading.alternate : reading.candidates) ?? [];
      const literal = readLiteral(field, reading.text);
      const maximum = candidates[0]?.score ?? 0;
      if (literal && reading.confidence >= .4) {
        const mark = candidatesFor(literal);
        mark.support += weight * (1 + reading.confidence * 1.2);
        mark.literals += Number(reading.confidence >= .57);
        mark.strongest = Math.max(mark.strongest, reading.confidence);
        if (reading.confidence >= .57) viewLeaders.push(literal);
      } else if (maximum >= .45) {
        viewLeaders.push(candidates[0].text);
      }
      for (const [index, candidate] of candidates.entries()) {
        if (candidate.score < 1e-8) continue;
        const mark = candidatesFor(candidate.text);
        mark.support += weight * Math.sqrt(candidate.score / maximum) * Math.max(.12, Math.sqrt(maximum));
        mark.peak = Math.max(mark.peak, candidate.score);
        mark.views += Number(index === 0 && maximum >= .04);
      }
    }
    const options = [...alternatives.values()].sort((a, b) => b.support - a.support);
    return {options, disagreement: new Set(viewLeaders).size > 1};
  }

  function selectInk(field, variants, ranked) {
    if (!ranked.options.length) return combined(field, variants);
    const top = ranked.options[0];
    const next = ranked.options[1];
    const confidence = top.literals >= 2 ? 93 + 5 * top.strongest
      : top.literals === 1 ? 67 + 20 * top.strongest
      : top.views >= 2 ? 65 : 46;
    if ((field === "ns" || field === "ew") && top.strongest < .65) return {value: "", confidence: null};
    return {value: top.value, confidence: field === "ns" || field === "ew" ? top.strongest * 100 : confidence,
      risk: Math.max(0, 2.3 - 1.05 * top.literals - .24 * top.views)
        + (next ? 1.7 * next.support / top.support : 0) + Number(ranked.disagreement) * .75};
  }

  function combined(field, variants) {
    const raw = variants.raw;
    const first = observation(field, raw);
    const retry = observation(field, variants.gray);
    if (!retry.value) return first;
    if (!first.value || first.confidence < 50 && retry.confidence >= 62) return retry;
    if (first.value === retry.value) {
      return {value: first.value, confidence: Math.max(first.confidence, retry.confidence)};
    }
    if (first.confidence < 70 && retry.confidence >= 74) return {...retry, confidence: 66};
    return {...first, confidence: Math.min(first.confidence, 67)};
  }

  function quietUnplayedRuns(rows) {
    const isEmpty = (row) => !row.contract && !row.declarer && !row.result && !row.writtenScore && !row.lead;
    let start = 0;
    while (start < rows.length) {
      if (!isEmpty(rows[start])) { start += 1; continue; }
      let end = start + 1;
      while (end < rows.length && isEmpty(rows[end])) end += 1;
      // Unplayed cards usually form a run. Paper texture and rules in those rows are kept as optional details.
      if (end - start >= 3) {
        for (const row of rows.slice(start, end)) {
          if (row.ocrWarnings.includes(unclearBlankRow)) {
            row.ocrWarnings = row.ocrWarnings.filter((message) => message !== unclearBlankRow);
            row.ocrDetails.push(unclearBlankRow);
          }
        }
      }
      start = end;
    }
  }

  function flagCompatibleScores(rows, scoring = root.BridgeScoring) {
    for (const row of rows) {
      const {board, contract, declarer, result, writtenScore, confidence = {}, ocrWarnings} = row;
      if (ocrWarnings.length || !writtenScore || Math.max(confidence.ns ?? 0, confidence.ew ?? 0) < 91) continue;
      const bid = scoring.parseContract(contract);
      if (!bid || bid.pass) continue;
      const calculated = scoring.scoreDuplicate(board, contract, declarer, result);
      if (calculated === null || calculated === Number(writtenScore)) continue;
      const doubling = {1: "", 2: "X", 4: "XX"}[bid.multiplier];
      const alternatives = ["C", "D", "H", "S", "NT"].filter((strain) => strain !== bid.strain)
        .map((strain) => `${bid.level}${strain}${doubling}`);
      for (const level of [bid.level - 1, bid.level + 1]) {
        if (level >= 1 && level <= 7) alternatives.push(`${level}${bid.strain}${doubling}`);
      }
      if (alternatives.some((code) => scoring.scoreDuplicate(board, code, declarer, result) === Number(writtenScore))) {
        ocrWarnings.push("手写分与定约换算冲突，请核对定约的阶数和花色。");
      }
    }
  }

  function likelyRowShift(rows, scoring = root.BridgeScoring) {
    const offsets = [-2, -1, 1, 2];
    const votes = offsets.map((offset) => ({offset, against: 0, for: 0}));
    for (const row of rows) {
      const {board, contract, declarer, result, writtenScore, confidence = {}} = row;
      if (!writtenScore || Math.max(confidence.ns ?? 0, confidence.ew ?? 0) < 76) continue;
      const original = scoring.scoreDuplicate(board, contract, declarer, result);
      if (original === null) continue;
      const written = Number(writtenScore);
      for (const vote of votes) {
        const moved = board + vote.offset;
        if (moved < 1 || moved > rows.length) continue;
        const neighbor = scoring.scoreDuplicate(moved, contract, declarer, result);
        if (neighbor === original) continue;
        if (original === written) vote.against++;
        else if (neighbor === written) vote.for++;
      }
    }
    return votes.some((vote) => vote.for >= 4 && vote.for >= 3 * vote.against + 3);
  }

  function reconcileScore(board, values, rankSets) {
    const scoring = root.BridgeScoring;
    const {ns, ew, contract, declarer, result} = values;
    if (Boolean(ns.value) === Boolean(ew.value) || scoring.parseContract(contract.value)?.pass) return null;
    const score = ns.value ? ns : ew;
    if (score.confidence < 76) return null;
    const written = Number(score.value) * (ns.value ? 1 : -1);
    const selected = {contract: contract.value, declarer: declarer.value, result: result.value};
    if (scoring.scoreDuplicate(board, selected.contract, selected.declarer, selected.result) === written) return null;
    const comparisons = [];
    for (const field of ["contract", "declarer", "result"]) {
      const ranked = rankSets[field].options;
      if (ranked.length < 2) continue;
      const top = ranked[0];
      for (const option of ranked.slice(1, 4)) {
        if (option.support < top.support * .13
          || !option.literals && !option.views && option.peak < (score.confidence >= 93 ? .012 : .035)) continue;
        const proposed = {...selected, [field]: option.value};
        if (scoring.scoreDuplicate(board, proposed.contract, proposed.declarer, proposed.result) === written) {
          comparisons.push({field, option, strength: option.support / top.support});
        }
      }
    }
    comparisons.sort((a, b) => b.strength - a.strength);
    const best = comparisons[0];
    if (!best || comparisons[1]?.strength > best.strength * .8) return null;
    if (!best.option.literals && best.option.peak < .15 && score.confidence < 87) return null;
    values[best.field] = {...values[best.field], value: best.option.value, confidence: 66, assisted: true};
    return best.field;
  }

  function doublingRisk(value, variants, reversed) {
    const base = value.replace(/X+$/, "");
    const bid = root.BridgeScoring.parseContract(value);
    if (!bid || bid.pass) return 0;
    let competingMarks = 0;
    let incomplete = 0;
    for (const reading of Object.values(variants)) {
      const candidates = (reversed ? reading.alternate : reading.candidates) ?? [];
      const best = candidates[0]?.score ?? 0;
      if (candidates.some(({text, score}) => text !== value && text.replace(/X+$/, "") === base
        && score >= Math.max(.001, best * .025))) competingMarks++;
      if (reading.text && readLiteral("contract", reading.text) !== value) incomplete++;
    }
    return (competingMarks >= 2 ? .95 : 0) + (bid.multiplier > 1 && bid.level >= 5 && incomplete ? 1.8 : 0);
  }

  function hasSupportedScoreConflict(record, evidence, reversed) {
    const {scoreDuplicate} = root.BridgeScoring;
    const lane = record.raw.ns ? "ns" : "ew";
    if (!record.writtenScore || record.confidence[lane] < 85) return false;
    const {board, contract, declarer, result} = record;
    const calculated = scoreDuplicate(board, contract, declarer, result);
    const written = Number(record.writtenScore);
    if (calculated === null || calculated === written) return false;
    const scoreReads = Object.values(evidence[lane].variants);
    const agreeing = scoreReads.filter(({text, confidence}) => confidence >= .75
      && readLiteral(lane, text) === record.raw[lane]);
    if (agreeing.length < 2) return false;

    const selected = {contract, declarer, result};
    return Object.keys(selected).some((field) => {
      const swapped = reversed && field !== "result";
      const column = swapped ? (field === "contract" ? "declarer" : "contract") : field;
      return Object.values(evidence[column].variants).some((reading) => {
        const candidates = (swapped ? reading.alternate : reading.candidates) ?? [];
        const minimum = Math.max(.001, (candidates[0]?.score ?? 0) * .05);
        return candidates.some(({text, score}) => {
          if (text === selected[field] || score < minimum) return false;
          const other = {...selected, [field]: text};
          return scoreDuplicate(board, other.contract, other.declarer, other.result) === written;
        });
      });
    });
  }

  function buildPaddleRows(evidence, table, {reviewThreshold = 2.8} = {}) {
    const fields = columns.map(({name}) => name);
    const core = ["contract", "declarer", "result"];
    const rankings = evidence.map((row) => Object.fromEntries(fields.map((name) => [name, rankInk(name, row[name].variants)])));
    const inversions = evidence.map((row) => ({contract: rankInk("contract", row.declarer.variants, true),
      declarer: rankInk("declarer", row.contract.variants, true)}));
    const proven = (rank) => (rank.options[0]?.literals ?? 0) > 0;
    const doubleLiteral = (rank) => proven(rank.contract) && proven(rank.declarer);
    const reverseVotes = inversions.filter(doubleLiteral).length;
    const forwardVotes = rankings.filter(doubleLiteral).length;
    const reverseSheet = reverseVotes >= 4 && reverseVotes >= forwardVotes * 2 + 2;
    const readings = Object.fromEntries(fields.map((name) => [name, []]));
    const diagnostics = [];
    for (const [i, row] of evidence.entries()) {
      const forward = rankings[i];
      const inverse = inversions[i];
      const reversed = !doubleLiteral(forward) && (doubleLiteral(inverse)
        || reverseSheet && proven(inverse.declarer) && inverse.contract.options[0]?.support >= .19);
      const source = (name) => reversed && (name === "contract" || name === "declarer")
        ? row[name === "contract" ? "declarer" : "contract"] : row[name];
      const ranks = reversed ? {...forward, ...inverse} : forward;
      const values = Object.fromEntries(fields.map((name) => [name, {
        ...selectInk(name, source(name).variants, ranks[name]), ink: source(name).ink,
      }]));
      if (reversed) values.contract.reversed = true;
      const explicitPass = ranks.contract.options.some(({value, literals}) => value === "AP" && literals > 0);
      const conflictingPass = values.contract.value === "AP" && (proven(ranks.declarer) && proven(ranks.result)
        || [values.ns, values.ew].some(({value, confidence}) => value && Number(value) !== 0 && confidence >= 85));
      if (values.contract.value === "AP" && explicitPass) {
        values.contract.confidence = Math.max(90, values.contract.confidence);
        for (const name of ["declarer", "lead", "result"]) {
          if (!proven(ranks[name]) || values[name].value === "=") values[name].value = "";
        }
      }
      const scoreEvidence = ["contract", "result", "ns", "ew"].some((name) => values[name].confidence >= 50);
      const otherEvidence = values.declarer.confidence >= 50 && values.lead.confidence >= 50;
      if (!scoreEvidence && !otherEvidence) {
        for (const entry of Object.values(values)) Object.assign(entry, {value: "", confidence: null});
      }
      const adjusted = reconcileScore(i + 1, values, ranks);
      for (const name of fields) readings[name].push(values[name]);
      const risks = (values.contract.value === "AP" ? ["contract"] : core)
        .map((name) => values[name].risk ?? 3).sort((a, b) => b - a);
      const directionCorrection = Object.values(source("declarer").variants).some(({text}) => {
        const literal = normalizedInk(text);
        return /^[NESW]{2,3}$/.test(literal) && new Set(literal).size > 1;
      });
      const risk = risks[0] + .42 * (risks[1] ?? 0) + .18 * (risks[2] ?? 0)
        + (adjusted ? .9 : 0) + Number(directionCorrection) * 2.8
        + doublingRisk(values.contract.value, source("contract").variants, reversed)
        + (!reversed && proven(inverse.declarer) && reverseVotes >= 2 ? .75 : 0);
      diagnostics.push({risk, adjusted, reversed, conflictingPass, ink: row.contract.ink});
    }
    const rows = readings.contract.map((_, i) => {
      const record = candidateRow(i + 1, table, readings);
      const hint = diagnostics[i];
      if (hint.conflictingPass) record.ocrWarnings.push("疑似全不叫，但同一行也识别到了有定约的记录，请核对原图。");
      if (!record.ocrWarnings.length && hint.adjusted) record.ocrWarnings.push("手写分支持了另一读数，请与原图核对。");
      if (!record.ocrWarnings.length && hint.risk >= reviewThreshold && core.some((name) => record[name])) {
        record.ocrWarnings.push("多次识别的核心字段证据不足或有分歧，请核对原图。");
      }
      if (!record.ocrWarnings.length && hasSupportedScoreConflict(record, evidence[i], hint.reversed)) {
        const calculated = root.BridgeScoring.scoreDuplicate(i + 1, record.contract, record.declarer, record.result);
        record.ocrWarnings.push(`手写南北分 ${record.writtenScore}，按当前记录换算为 ${calculated}。手写分与另一识别候选相符，请核对原图。`);
      }
      return record;
    });
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (core.some((name) => row[name]) || row.ocrWarnings.length || diagnostics[i].ink < .046) continue;
      const nearby = rows.slice(Math.max(0, i - 2), i + 3);
      if (nearby.filter((neighbor) => neighbor.contract).length >= 3) {
        row.ocrWarnings.push("打过的牌副之间有疑似定约标记，请区分全不叫与空行。");
      }
    }
    quietUnplayedRuns(rows);
    flagCompatibleScores(rows);
    return {rows, columns: readings, engine: "PP-OCRv5", diagnostics};
  }

  async function recognizePaddleTable(image, corners, {boardCount, table, onProgress = () => {}, includeEvidence = false}) {
    if (!Number.isSafeInteger(table) || table < 1) throw new Error("请先选择要识别的桌号。");
    onProgress({stage: "rectify", progress: .03, message: "正在校正表格并逐格裁切"});
    const grid = rectifyGrid(image, corners, boardCount);
    const prepared = root.BridgePhotoGrid.cells(grid, boardCount);
    const items = [];
    for (let row = 0; row < boardCount; row++) {
      for (let j = 0; j < columns.length; j++) {
        const cell = prepared[row][j];
        if (cell.ink >= columns[j].inkThreshold) {
          items.push({id: row * columns.length + j, field: columns[j].name, source: cell.canvas});
        }
      }
    }
    onProgress({stage: "load", progress: .14, message: "正在加载本地手写识别模型"});
    const {recognizeBridgeCrops} = await import(paddleModule);
    const first = await recognizeBridgeCrops(items, {
      variants: ["raw"],
      progress: (progress) => onProgress({
        stage: "recognize", progress: .19 + progress * .36, message: "正在逐格识别定约、庄家和成绩",
      }),
    });
    const predictions = new Map(first.map((item) => [item.id, item.variants]));
    const secondLook = items.filter((item) => item.field !== "lead"
      || (observation(item.field, predictions.get(item.id).raw).confidence ?? 0) < 70);
    const repeated = await recognizeBridgeCrops(secondLook, {
      variants: ["gray"],
      progress: (progress) => onProgress({
        stage: "review", progress: .55 + progress * .13, message: "正在用灰度图交叉核对成绩",
      }),
    });
    for (const refreshed of repeated) Object.assign(predictions.get(refreshed.id), refreshed.variants);
    const wide = root.BridgePhotoGrid.cells(grid, boardCount, true);
    const extra = await recognizeBridgeCrops(secondLook.map((item) => ({...item,
      source: wide[Math.floor(item.id / columns.length)][item.id % columns.length].canvas,
    })), {variants: ["gray"], progress: (progress) => onProgress({
      stage: "review", progress: .68 + progress * .13, message: "正在复读格线附近的笔画",
    })});
    for (const item of extra) predictions.get(item.id).wide = item.variants.gray;
    const coreCrops = items.filter(({field}) => field === "contract" || field === "declarer" || field === "result");
    let secondUnavailable = false;
    try {
      const {recognizeSecondCrops} = await import(secondModule);
      const crossCheck = await recognizeSecondCrops(coreCrops, {
        progress: (progress) => onProgress({
          stage: "review", progress: .81 + progress * .12, message: "正在用第二个模型复核定约、庄家与结果",
        }),
      });
      for (const {id, variants} of crossCheck) Object.assign(predictions.get(id), variants);
    } catch (error) {
      secondUnavailable = true;
      console.warn("PP-OCRv6 cross-check unavailable", error);
    }
    const evidence = prepared.map((cells, row) => Object.fromEntries(columns.map(({name}, j) => [name, {
      ink: cells[j].ink, variants: predictions.get(row * columns.length + j) ?? {},
    }])));
    const output = buildPaddleRows(evidence, table, secondUnavailable ? {reviewThreshold: 2.45} : undefined);
    output.engine = secondUnavailable ? "PP-OCRv5" : "PP-OCRv5 + PP-OCRv6";
    output.secondUnavailable = secondUnavailable;
    if (!secondUnavailable) {
      try {
        // Learn semantic field readings after the two original models determine whether the
        // contract and declarer columns were handwritten in reversed order. These readings
        // are auxiliary evidence only; the original decoded values and warnings are retained.
        const {recognizeSpecialistCrops} = await import(specialistModule);
        const fields = ["contract", "declarer", "lead", "result"];
        const specialistCrops = prepared.flatMap((cells, row) => fields.map((field, column) => {
          const physical = output.diagnostics[row].reversed && column < 2 ? 1 - column : column;
          return {id: row * fields.length + column, field, source: cells[physical].canvas};
        }));
        const votes = await recognizeSpecialistCrops(specialistCrops, {
          progress: (progress) => onProgress({
            stage: "review", progress: .93 + progress * .06, message: "正在用桥牌专项手写模型辅助核对",
          }),
        });
        if (votes.length !== specialistCrops.length) throw new Error("专项识别结果不完整。");
        const byId = new Map(votes.map(vote => [vote.id, vote]));
        // Validate all fields before publishing any specialist evidence, so a failed optional
        // model cannot partially alter the pre-existing review behavior.
        const byRow = output.rows.map((record, row) => Object.fromEntries(fields.map((field, column) => {
          const vote = byId.get(row * fields.length + column);
          if (!vote || vote.field !== field || typeof vote.prediction !== "string"
            || !Number.isFinite(vote.confidence) || vote.confidence < 0 || vote.confidence > 1) {
            throw new Error("专项识别结果无效。");
          }
          return [field, {prediction: vote.prediction, confidence: vote.confidence}];
        })));
        output.rows.forEach((record, row) => {
          record.specialist = byRow[row];
          record.ocrCoreRisks = Object.fromEntries(["contract", "declarer", "result"].map(field =>
            [field, Number.isFinite(output.columns[field][row].risk) ? output.columns[field][row].risk : 0]));
        });
        output.engine += " + 桥牌专项模型";
        output.specialistUnavailable = false;
      } catch (error) {
        output.specialistUnavailable = true;
        console.warn("Bridge specialist OCR unavailable", error);
      }
    } else output.specialistUnavailable = true;
    onProgress({stage: "review", progress: 1, message: "本地手写识别完成，请核对候选记录"});
    return includeEvidence ? {...output, evidence} : output;
  }

  async function recognizeTable(image, corners, options) {
    if (!root.BridgePhotoGrid) throw new Error("新版裁格组件未加载，请刷新网页。");
    return recognizePaddleTable(image, corners, options);
  }

  const api = Object.freeze({recognizeTable, suggestCorners, rectifyGrid, cropBoard, likelyRowShift});
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {quietUnplayedRuns, flagCompatibleScores, likelyRowShift, buildPaddleRows};
  }
  else root.BridgeOcr = api;
})(globalThis);
