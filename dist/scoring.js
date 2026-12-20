(function installBridgeScoring(root) {
  "use strict";

  const directions = ["N", "E", "S", "W"];
  const vulnerabilityCycle = [
    "None", "NS", "EW", "Both",
    "NS", "EW", "Both", "None",
    "EW", "Both", "None", "NS",
    "Both", "None", "NS", "EW",
  ];
  const impThresholds = [
    20, 50, 90, 130, 170, 220, 270, 320, 370, 430, 500, 600,
    750, 900, 1100, 1300, 1500, 1750, 2000, 2250, 2500, 3000,
    3500, 4000,
  ];
  const suitCodes = { "♣": "C", "♦": "D", "♥": "H", "♠": "S" };
  const directionCodes = { 北: "N", 东: "E", 南: "S", 西: "W" };

  function cleanedText(value) {
    return String(value ?? "").normalize("NFKC").trim();
  }

  function signedText(value) {
    return cleanedText(value).replace(/[−–—]/g, "-");
  }

  function cardText(value) {
    return cleanedText(value).toUpperCase()
      .replace(/[♣♦♥♠]/g, (suit) => suitCodes[suit])
      .replace(/[\s\uFE0F]/g, "");
  }

  function parseContract(value) {
    const input = cardText(value).replace(/×/g, "X").replace("无将", "NT");
    if (["P", "AP", "PASS", "PASSOUT", "ALLPASS", "全不叫", "全派司"].includes(input)) {
      return { code: "AP", level: 0, strain: "", multiplier: 1, pass: true };
    }
    const parts = /^([1-7])(NT|N|[CDHS])(X{0,2})$/.exec(input);
    if (!parts) return null;
    const [, levelCode, strainCode, doubling] = parts;
    const strain = strainCode === "N" ? "NT" : strainCode;
    return {
      code: levelCode + strain + doubling,
      level: Number(levelCode),
      strain,
      multiplier: 2 ** doubling.length,
      pass: false,
    };
  }

  function parseResult(value) {
    const input = signedText(value);
    if (["=", "0", "正好"].includes(input)) return { code: "=", differential: 0 };
    if (!/^[+-]\d{1,2}$/.test(input)) return null;
    const differential = Number(input);
    if (!differential) return { code: "=", differential: 0 };
    return { code: differential > 0 ? "+" + differential : String(differential), differential };
  }

  function parseLead(value) {
    const input = cardText(value);
    if (!input) return "";
    const parts = /^([CDHS])(10|[2-9TJQKAX])$/.exec(input);
    if (!parts) return null;
    const [, suit, rank] = parts;
    return suit + (rank === "10" ? "T" : rank);
  }

  function normalizeDeclarer(value) {
    const input = cleanedText(value).toUpperCase();
    return directionCodes[input] ?? input;
  }

  function boardInfo(board) {
    if (!Number.isSafeInteger(board) || board < 1) return null;
    const index = board - 1;
    return {
      board,
      dealer: directions[index % directions.length],
      vulnerability: vulnerabilityCycle[index % vulnerabilityCycle.length],
    };
  }

  function duplicatePoints(board, contract, declarer, result) {
    const side = declarer === "N" || declarer === "S" ? "NS" : "EW";
    const { vulnerability } = boardInfo(board);
    const vulnerable = vulnerability === "Both" || vulnerability === side;
    const { level, strain, multiplier } = contract;
    const { differential } = result;
    let points;

    if (differential < 0) {
      const undertricks = -differential;
      if (multiplier === 1) {
        points = -undertricks * (vulnerable ? 100 : 50);
      } else {
        const doubledPenalty = vulnerable
          ? 200 + 300 * (undertricks - 1)
          : 100 + 200 * Math.min(undertricks - 1, 2) + 300 * Math.max(undertricks - 3, 0);
        points = -doubledPenalty * (multiplier / 2);
      }
    } else {
      const trickPoints = strain === "C" || strain === "D" ? 20 : 30;
      const notrumpBonus = strain === "NT" ? 10 : 0;
      const contractPoints = (level * trickPoints + notrumpBonus) * multiplier;
      const gameBonus = contractPoints >= 100 ? (vulnerable ? 500 : 300) : 50;
      const slamBonuses = vulnerable ? { 6: 750, 7: 1500 } : { 6: 500, 7: 1000 };
      const slamBonus = slamBonuses[level] ?? 0;
      const makingDoubledBonus = multiplier === 1 ? 0 : 25 * multiplier;
      const overtrickPoints = multiplier === 1
        ? trickPoints
        : (vulnerable ? 200 : 100) * (multiplier / 2);
      points = contractPoints + gameBonus + slamBonus + makingDoubledBonus
        + overtrickPoints * differential;
    }

    return side === "NS" ? points : -points;
  }

  function feasibleTrickCount(contract, result) {
    const tricks = contract.level + 6 + result.differential;
    return tricks >= 0 && tricks <= 13;
  }

  function scoreDuplicate(board, contractValue, declarerValue, resultValue) {
    const contract = parseContract(contractValue);
    if (!boardInfo(board) || !contract) return null;
    if (contract.pass) return 0;
    const declarer = normalizeDeclarer(declarerValue);
    const result = parseResult(resultValue);
    if (!directions.includes(declarer) || !result || !feasibleTrickCount(contract, result)) {
      return null;
    }
    return duplicatePoints(board, contract, declarer, result);
  }

  function validateRow(row) {
    const contractText = cleanedText(row.contract);
    const declarer = normalizeDeclarer(row.declarer);
    const leadText = cleanedText(row.lead);
    const resultText = signedText(row.result);
    const writtenScore = signedText(row.writtenScore);
    const confirmed = row.confirmed === true;
    const errors = [];
    const warnings = [];
    const parsedContract = parseContract(contractText);
    const parsedLead = parseLead(leadText);
    const parsedResult = parseResult(resultText);
    const record = {
      board: row.board,
      table: row.table,
      contract: parsedContract?.code ?? contractText,
      declarer,
      lead: parsedLead ?? leadText,
      result: parsedResult?.code ?? resultText,
      writtenScore,
      confirmed,
      status: "unplayed",
      score: null,
      delta: null,
      imp: null,
      errors,
      warnings,
    };

    if (!boardInfo(row.board)) errors.push("牌号应为正整数。");
    if (!Number.isSafeInteger(row.table) || row.table < 1) errors.push("桌号应为正整数。");
    if (!contractText && !declarer && !leadText && !resultText && !writtenScore && !errors.length) {
      return record;
    }

    if (!parsedContract) {
      errors.push(contractText ? "定约格式应为 4S、5DX、5DXX 或 AP。" : "请补填定约，或清空这一条未打记录。");
    } else if (parsedContract.pass) {
      if (declarer || leadText || (resultText && parsedResult?.differential !== 0)) {
        errors.push("全不叫（AP）无需庄家、首攻或墩数结果。");
      }
      record.result = "";
    } else {
      if (!directions.includes(declarer)) errors.push("请选择庄家 N、E、S 或 W。");
      if (!parsedResult) {
        errors.push("请填写 =、+1 或 -2 等墩数结果。");
      } else if (!feasibleTrickCount(parsedContract, parsedResult)) {
        errors.push("此定约和结果对应的赢墩数超出 0 至 13。");
      }
      if (parsedLead === null) warnings.push("首攻格式无法识别，请核对原记录。");
    }

    if (errors.length) {
      record.status = "invalid";
      return record;
    }

    record.score = parsedContract.pass ? 0 : duplicatePoints(row.board, parsedContract, declarer, parsedResult);
    if (writtenScore) {
      const writtenNumber = Number(writtenScore);
      if (!/^[+-]?\d+$/.test(writtenScore) || !Number.isSafeInteger(writtenNumber)) {
        warnings.push("原写得分应为南北视角的整数，请核对。");
      } else if (writtenNumber !== record.score) {
        warnings.push(`原写南北得分 ${writtenNumber}，定约换算为 ${record.score}，请核对。`);
      }
    }
    record.status = confirmed ? "confirmed" : "pending";
    return record;
  }

  function calculateDatum(scores, mode = "mean", trimThreshold = 3) {
    const played = scores.filter((score) => Number.isSafeInteger(score));
    if (!played.length) return null;
    let count = played.length;
    let sum = played.reduce((total, score) => total + score, 0);
    if (mode === "trim" && count >= trimThreshold && count >= 3) {
      sum -= Math.min(...played) + Math.max(...played);
      count -= 2;
    }
    if (sum === 0) return 0;
    const rounded = Math.floor((2 * Math.abs(sum) + 10 * count) / (20 * count)) * 10;
    return rounded ? Math.sign(sum) * rounded : 0;
  }

  function calculateImp(delta) {
    if (!Number.isFinite(delta)) return null;
    const magnitude = Math.abs(delta);
    let imps = 0;
    for (const threshold of impThresholds) {
      if (magnitude < threshold) break;
      imps += 1;
    }
    return delta < 0 && imps ? -imps : imps;
  }

  function calculateResults(session, rows) {
    const { boardCount, tableCount, mode = "mean", trimThreshold = 3, format = "imp", roster = {} } = session;
    const summary = {
      boards: [],
      tables: [],
      issues: [],
      canExport: false,
      playedCount: 0,
      unplayedCount: 0,
    };
    const addIssue = (board, table, severity, message) => {
      summary.issues.push({ board, table, severity, message });
    };
    if (!Number.isSafeInteger(boardCount) || boardCount < 1
      || !Number.isSafeInteger(tableCount) || tableCount < 1
      || boardCount * tableCount > 100000) {
      addIssue(null, null, "error", "牌副数和桌数须为正整数，且记录总数不得超过 100,000。");
      return summary;
    }
    if (mode !== "mean" && mode !== "trim") {
      addIssue(null, null, "error", "请选择一种 Datum 算法。");
    }
    if (mode === "trim" && (!Number.isSafeInteger(trimThreshold) || trimThreshold < 3)) {
      addIssue(null, null, "error", "Datum 自适应阈值须为至少 3 的整数。");
    }
    if (format !== "imp" && format !== "mp") addIssue(null, null, "error", "请选择 IMP 或 MP 赛制。");

    const bySeat = new Map();
    for (const row of rows) {
      const { board, table } = row;
      if (!Number.isSafeInteger(board) || board < 1 || board > boardCount
        || !Number.isSafeInteger(table) || table < 1 || table > tableCount) {
        addIssue(board, table, "error", "记录超出本场牌号或桌号范围。");
        continue;
      }
      const key = `${board}:${table}`;
      if (bySeat.has(key)) {
        addIssue(board, table, "error", "同一牌号和桌号有多条记录，请保留正确的一条。");
        continue;
      }
      bySeat.set(key, row);
    }

    for (let table = 1; table <= tableCount; table += 1) {
      const source = roster?.[table] ?? {};
      const seats = Object.fromEntries(directions.map((direction) => [direction, cleanedText(source[direction])]));
      summary.tables.push({ table, roster: seats, played: 0, nsImp: 0, ewImp: 0,
        nsMp: 0, ewMp: 0, mpTop: 0, mpBoards: 0 });
    }

    let pendingCount = 0;
    for (let board = 1; board <= boardCount; board += 1) {
      const records = [];
      for (let table = 1; table <= tableCount; table += 1) {
        const key = `${board}:${table}`;
        const record = validateRow(bySeat.get(key) ?? { board, table });
        records.push(record);
        for (const message of record.errors) addIssue(board, table, "error", message);
        for (const message of record.warnings) addIssue(board, table, "warning", message);
        if (record.status === "pending") pendingCount += 1;
        if (record.status === "unplayed") summary.unplayedCount += 1;
      }

      const played = records.filter((record) => record.score !== null);
      const datum = calculateDatum(played.map((record) => record.score), mode, trimThreshold);
      const mpTop = played.length >= 2 ? 2 * (played.length - 1) : null;
      for (const record of records) {
        record.nsMp = null;
        record.ewMp = null;
        if (record.score === null) continue;
        record.delta = record.score - datum;
        record.imp = calculateImp(record.delta);
        const tableResult = summary.tables[record.table - 1];
        tableResult.played += 1;
        tableResult.nsImp += record.imp;
        tableResult.ewImp -= record.imp;
        if (mpTop !== null && format === "mp") {
          const comparisonPoints = played.reduce((points, other) =>
            other === record ? points : points + (record.score > other.score ? 2 : Number(record.score === other.score)), 0);
          record.nsMp = comparisonPoints;
          record.ewMp = mpTop - comparisonPoints;
          tableResult.nsMp += record.nsMp;
          tableResult.ewMp += record.ewMp;
          tableResult.mpTop += mpTop;
          tableResult.mpBoards += 1;
        }
        summary.playedCount += 1;
      }
      summary.boards.push({ ...boardInfo(board), datum, mpTop, records });
    }

    summary.canExport = summary.playedCount > 0 && pendingCount === 0
      && !summary.issues.some((issue) => issue.severity === "error");
    return summary;
  }

  const api = Object.freeze({
    boardInfo,
    parseContract,
    parseResult,
    parseLead,
    scoreDuplicate,
    validateRow,
    calculateResults,
    calculateDatum,
    calculateImp,
  });
  root.BridgeScoring = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
