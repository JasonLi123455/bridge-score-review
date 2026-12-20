(function installBridgeLogic(root) {
  "use strict";

  const directions = "NESW";
  const suits = "SHDC";
  const strains = [...suits, "NT"];
  const ranks = "AKQJT98765432";
  const vulnerabilityNames = {NONE: "None", LOVE: "None", "-": "None", NS: "NS", EW: "EW", ALL: "Both", BOTH: "Both"};
  const workerUrl = new URL("./pbn-worker.mjs", document.currentScript?.src || location.href);

  function parseDeal(source, board) {
    const matched = /^([NESW]):\s*(.+)$/i.exec(source.trim());
    if (!matched) throw new Error(`PBN 第 ${board} 副的 Deal 格式有误。`);
    const start = directions.indexOf(matched[1].toUpperCase());
    const handStrings = matched[2].toUpperCase().split(/\s+/);
    if (handStrings.length !== 4) throw new Error(`PBN 第 ${board} 副应列出四个方向的手牌。`);
    const hands = new Array(4);
    const cards = new Set();
    for (const [i, text] of handStrings.entries()) {
      if (text === "-") continue;
      const hand = text.split(".");
      if (hand.length !== 4 || hand.some((holding) => !/^[AKQJT2-9]*$/.test(holding))) {
        throw new Error(`PBN 第 ${board} 副有无法识别的花色或点数。`);
      }
      if (hand.join("").length > 13) throw new Error(`PBN 第 ${board} 副有超过 13 张牌的一手。`);
      for (const [suit, holding] of hand.entries()) {
        for (const rank of holding) {
          const card = suits[suit] + rank;
          if (cards.has(card)) throw new Error(`PBN 第 ${board} 副重复出现 ${card}。`);
          cards.add(card);
        }
      }
      hands[(start + i) % 4] = hand;
    }
    if (cards.size !== 52) return null;
    const canonical = hands.map((hand) => hand.map((holding) =>
      [...ranks].filter((rank) => holding.includes(rank)).join("")).join(".")).join(" ");
    return {cards: `N:${canonical}`, hands, table: null};
  }

  function parsePbn(text) {
    const deals = new Map();
    let tags = {};
    function saveBoard() {
      if (!/^\d+$/.test(tags.board ?? "") || !tags.deal || tags.deal === "?") return;
      const board = Number(tags.board);
      if (!Number.isSafeInteger(board) || board < 1) throw new Error("PBN 中的牌号应为正整数。");
      const deal = parseDeal(tags.deal, board);
      if (!deal) return;
      if (deals.has(board)) {
        if (deals.get(board).cards !== deal.cards) throw new Error(`PBN 第 ${board} 副出现了不同牌型。`);
        return;
      }
      deal.vulnerability = vulnerabilityNames[tags.vulnerable?.toUpperCase()];
      deals.set(board, deal);
    }

    const token = /^[\t ]*%[^\r\n]*|\{[^}]*\}|;[^\r\n]*|\[\s*([a-z][a-z0-9_]*)\s+"((?:[^"\\]|\\.)*)"\s*\]/gim;
    for (const [, key, value] of String(text).replace(/^\ufeff/, "").matchAll(token)) {
      if (!key) continue;
      const name = key.toLowerCase();
      if (name === "event" || (name === "board" && tags.board !== undefined)) {
        saveBoard();
        tags = {};
      }
      tags[name] = value.trim();
    }
    saveBoard();
    if (deals.size === 0) throw new Error("PBN 中没有同时包含牌号和完整四手牌的记录。");
    return deals;
  }

  function analyze(deals, boardLimit = 24) {
    const boards = [...deals.entries()].filter(([board, deal]) => board <= boardLimit && !deal.table)
      .map(([board, {cards}]) => ({board, cards}));
    if (!boards.length) return Promise.resolve(deals);
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(workerUrl, {type: "module"});
      } catch {
        reject(new Error("浏览器无法启动双明手分析。"));
        return;
      }
      const finish = (error) => {
        clearTimeout(timeout);
        worker.terminate();
        if (error) reject(new Error(error));
        else resolve(deals);
      };
      const timeout = setTimeout(() => finish("双明手分析耗时过长。"), 90_000);
      worker.addEventListener("error", () => finish("双明手分析组件加载失败。"));
      worker.addEventListener("message", ({data}) => {
        if (data.error) return finish(data.error);
        if (data.done) return finish();
        if (deals.has(data.board)) deals.get(data.board).table = data.table;
      });
      worker.postMessage(boards);
    });
  }

  function checkRecord(record, deals) {
    const deal = deals?.get(record.board);
    const {parseContract, parseLead, parseResult, boardInfo} = root.BridgeScoring;
    const contract = parseContract(record.contract);
    const seat = String(record.declarer ?? "").toUpperCase();
    const declarer = /^[NESW]$/.test(seat) ? directions.indexOf(seat) : -1;
    if (!deal || !contract || contract.pass || declarer < 0) return [];
    const warnings = [];
    const normalVulnerability = boardInfo(record.board)?.vulnerability;
    if (deal.vulnerability && deal.vulnerability !== normalVulnerability) {
      warnings.push("PBN 的局况与此牌号的标准局况不同，请核对牌号和牌谱。");
    }
    const lead = parseLead(record.lead);
    if (lead) {
      const leader = (declarer + 1) % 4;
      const suit = suits.indexOf(lead[0]);
      const holding = deal.hands[leader][suit];
      if (lead[1] === "X" ? !holding.length : !holding.includes(lead[1])) {
        const mismatch = lead[1] === "X"
          ? `在该花色无牌，无法首攻 ${lead}` : `没有首攻牌 ${lead}`;
        warnings.push(`按 PBN，首攻方 ${directions[leader]} ${mismatch}，请核对庄家、首攻和牌号。`);
      }
    }
    const result = parseResult(record.result);
    const table = deal.table?.[strains.indexOf(contract.strain)];
    if (!result || !table) return warnings;
    const tricks = contract.level + 6 + result.differential;
    if (tricks < 0 || tricks > 13) return warnings;
    const expected = table[declarer];
    const opponents = [(declarer + 1) % 4, (declarer + 3) % 4];
    const closest = opponents.filter((direction) => Math.abs(table[direction] - tricks) <= 1);
    const gap = tricks - expected;
    if (gap >= 3 || gap <= -4 || (gap >= 2 && closest.length && expected < contract.level + 6 && tricks >= contract.level + 6)) {
      const side = declarer % 2 === 0 ? "东西" : "南北";
      const suggested = closest.length ? `，${side}同花色的参考墩数更接近` : "";
      warnings.push(`双明手参考 ${record.declarer} 打 ${contract.strain} 为 ${expected} 墩，记录为 ${tricks} 墩${suggested}。请核对庄家、定约和结果。`);
    }
    return warnings;
  }

  root.BridgeLogic = Object.freeze({parsePbn, analyze, checkRecord});
})(globalThis);
