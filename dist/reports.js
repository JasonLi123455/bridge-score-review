(function () {
  "use strict";

  const assetRoot = new URL("./vendor/", document.currentScript.src);
  const pageSize = [841.89, 595.28];
  const margin = 39;
  const width = 764;
  const contentTop = 502;
  const contentBottom = 51;
  const seats = ["N", "S", "E", "W"];
  const seatNames = { N: "北", E: "东", S: "南", W: "西" };
  const vulnerabilityNames = { None: "双方无局", NS: "南北有局", EW: "东西有局", Both: "双方有局" };
  // The legacy scoring template's VP table for 24 scheduled boards, in hundredths.
  const vp24 = [
    1000, 1025, 1050, 1075, 1099, 1123, 1146, 1168, 1190, 1212, 1233, 1254, 1275, 1295, 1315,
    1334, 1353, 1372, 1390, 1408, 1426, 1443, 1460, 1476, 1492, 1508, 1524, 1539, 1554, 1569,
    1583, 1597, 1611, 1625, 1638, 1651, 1664, 1677, 1689, 1701, 1713, 1725, 1736, 1747, 1758,
    1769, 1779, 1789, 1799, 1809, 1819, 1829, 1838, 1847, 1856, 1865, 1874, 1882, 1890, 1898,
    1906, 1914, 1922, 1930, 1937, 1944, 1951, 1958, 1965, 1972, 1979, 1985, 1991, 1997, 2000,
  ];
  const kinds = {
    datum: { title: "Datum 成绩单", suffix: "datum" },
    comparison: { title: "逐副对比", suffix: "逐副对比" },
  };
  const mpKind = { title: "逐副 MP 成绩单", suffix: "逐副MP" };
  let assetPromise;

  function loadScript(globalName, file) {
    if (globalThis[globalName]) return Promise.resolve(globalThis[globalName]);
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL(file, assetRoot).href;
      script.onload = () => resolve(globalThis[globalName]);
      script.onerror = () => {
        script.remove();
        reject(new Error("PDF 组件加载失败，请重试。"));
      };
      document.head.append(script);
    });
  }

  function loadAssets() {
    if (!assetPromise) {
      assetPromise = Promise.all([
        loadScript("PDFLib", "pdf-lib.min.js"),
        loadScript("fontkit", "pdf-fontkit.min.js"),
        fetch(new URL("pdf-noto-sans-sc.ttf", assetRoot))
          .then((response) => {
            if (!response.ok) throw new Error("PDF 中文字体加载失败，请重试。");
            return response.arrayBuffer();
          }),
      ]).catch((error) => {
        assetPromise = undefined;
        throw error;
      });
    }
    return assetPromise;
  }

  function signed(value) {
    if (value === null || value === undefined) return "";
    return value > 0 ? "+" + value : String(value);
  }

  function makePainter(doc, pdf, font, latinFont) {
    const characterSet = new Set(font.getCharacterSet());
    const pending = [];
    const systemGlyphImages = new Map();
    const inks = {
      pine: "#135640",
      text: "#172F26",
      muted: "#486558",
      tint: "#E9F4ED",
      stripe: "#F3F8F4",
      line: "#C9DED0",
      white: "#FFFFFF",
      loss: "#8C343A",
    };
    const colors = Object.fromEntries(Object.entries(inks).map(([name, hex]) => [
      name,
      pdf.rgb(
        parseInt(hex.slice(1, 3), 16) / 255,
        parseInt(hex.slice(3, 5), 16) / 255,
        parseInt(hex.slice(5, 7), 16) / 255,
      ),
    ]));

    function rect(page, x, top, boxWidth, height, ink) {
      page.drawRectangle({ x, y: top - height, width: boxWidth, height, color: colors[ink] });
    }

    function rule(page, x, y, ruleWidth) {
      page.drawLine({ start: { x, y }, end: { x: x + ruleWidth, y }, thickness: 0.6, color: colors.line });
    }

    function fit(label, size, limit, measure) {
      if (measure(label, size) <= limit) return { label, size };
      size = Math.max(7, size * limit / measure(label, size));
      if (measure(label, size) <= limit) return { label, size };
      const characters = Array.from(label);
      let low = 0;
      let high = characters.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (measure(characters.slice(0, mid).join("") + "…", size) <= limit) low = mid;
        else high = mid - 1;
      }
      return { label: characters.slice(0, low).join("") + "…", size };
    }

    function alignX(x, limit, actualWidth, align) {
      if (align === "right") return x + limit - actualWidth;
      if (align === "center") return x + (limit - actualWidth) / 2;
      return x;
    }

    function writeUsingSystemFont(page, label, x, y, size, limit, align, ink) {
      // The embedded font covers ordinary names. System CJK fonts can supply rare glyphs outside its cmap.
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("当前浏览器无法绘制 PDF 中的生僻字。");
      const scale = 3;
      const setFont = (fontSize) => {
        context.font = `${fontSize * scale}px "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", "SimSun-ExtB", sans-serif`;
      };
      const measure = (value, fontSize) => {
        setFont(fontSize);
        return context.measureText(value).width / scale;
      };
      const fitted = fit(label, size, limit, measure);
      const actualWidth = measure(fitted.label, fitted.size);
      const height = fitted.size * 1.6;
      const imageWidth = Math.ceil((actualWidth + 2) * scale) / scale;
      const imageHeight = Math.ceil(height * scale) / scale;
      const cacheKey = JSON.stringify([fitted.label, fitted.size, ink]);
      if (!systemGlyphImages.has(cacheKey)) {
        canvas.width = imageWidth * scale;
        canvas.height = imageHeight * scale;
        setFont(fitted.size);
        context.textBaseline = "alphabetic";
        context.fillStyle = inks[ink];
        context.fillText(fitted.label, 0, fitted.size * 1.22 * scale);
        systemGlyphImages.set(cacheKey, doc.embedPng(canvas.toDataURL("image/png")));
      }
      const drawX = alignX(x, limit, actualWidth, align);
      pending.push(systemGlyphImages.get(cacheKey).then((asset) => {
        page.drawImage(asset, { x: drawX, y: y - fitted.size * 0.38, width: imageWidth, height: imageHeight });
      }));
    }

    function fontRuns(label) {
      return (label.match(/[\x20-\x7e]+|[^\x20-\x7e]+/gu) || []).map((value) => ({
        value, font: /^[\x20-\x7e]/u.test(value) ? latinFont : font,
      }));
    }

    function write(page, value, x, y, size, { limit = width, align = "left", ink = "text" } = {}) {
      const label = String(value ?? "").replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
      if (!label) return;
      if (Array.from(label).some((char) => !characterSet.has(char.codePointAt(0)))) {
        writeUsingSystemFont(page, label, x, y, size, limit, align, ink);
        return;
      }
      const measure = (text, fontSize) => fontRuns(text).reduce(
        (sum, run) => sum + run.font.widthOfTextAtSize(run.value, fontSize), 0,
      );
      const fitted = fit(label, size, limit, measure);
      let drawX = alignX(x, limit, measure(fitted.label, fitted.size), align);
      for (const run of fontRuns(fitted.label)) {
        page.drawText(run.value, { x: drawX, y, size: fitted.size, font: run.font, color: colors[ink] });
        drawX += run.font.widthOfTextAtSize(run.value, fitted.size);
      }
    }

    function row(page, x, top, height, columns, values, { header = false, shaded = false, total = false } = {}) {
      const rowWidth = columns.reduce((sum, column) => sum + column.width, 0);
      if (header || shaded || total) {
        rect(page, x, top, rowWidth, height, header ? "pine" : total ? "tint" : "stripe");
      }
      rule(page, x, top - height, rowWidth);
      const fontSize = header ? 9 : 9.4;
      const baseline = top - (height + fontSize) / 2 + 1.7;
      for (let index = 0; index < columns.length; index += 1) {
        const column = columns[index];
        const value = header ? column.label : values[index];
        write(page, value, x + 5, baseline, fontSize, {
          align: column.align || "center",
          limit: column.width - 10,
          ink: header ? "white" : column.signed && String(value).startsWith("-") ? "loss" : total ? "pine" : "text",
        });
        x += column.width;
      }
      return top - height;
    }

    return { write, rule, row, pending };
  }

  function addPage(report, heading, subtitle) {
    const { doc, painter, session, calculated } = report;
    const page = doc.addPage(pageSize);
    const title = String(session.title || "桥协周常");
    painter.write(page, heading, margin, 549, 24, { limit: 440, ink: "pine" });
    painter.write(page, title, pageSize[0] - 359, 550, 13, { limit: 320, align: "right", ink: "pine" });
    painter.write(page, `${session.boardCount} 副　·　${session.tableCount} 桌　·　有效成绩 ${calculated.playedCount} 条`,
      margin, 526, 10, { limit: 440, ink: "muted" });
    painter.write(page, subtitle || (session.mode === "trim"
      ? `Datum 自适应（有效结果达 ${session.trimThreshold ?? 3} 条去一高一低）` : "Datum 直接平均"),
      pageSize[0] - 359, 526, 10, { limit: 320, align: "right", ink: "muted" });
    painter.rule(page, margin, 515, width);
    return page;
  }

  function footer(report) {
    const pages = report.doc.getPages();
    pages.forEach((page, index) => {
      report.painter.rule(page, margin, 40, width);
      report.painter.write(page, "桥协周常 · 双人赛计分", margin, 25, 9, { ink: "muted" });
      report.painter.write(page, `第 ${index + 1} 页 / 共 ${pages.length} 页`, pageSize[0] - 239, 25, 9, {
        limit: 200, align: "right", ink: "muted",
      });
    });
  }

  function batches(items, batchSize) {
    const chunks = [];
    for (let start = 0; start < items.length; start += batchSize) {
      chunks.push(items.slice(start, start + batchSize));
    }
    return chunks;
  }

  function victoryPoints(imp, boards) {
    if (boards !== 24) return "";
    const winner = vp24[Math.min(Math.abs(imp), vp24.length - 1)];
    return ((imp < 0 ? 2000 - winner : winner) / 100).toFixed(2);
  }

  function drawDatum(report) {
    const { calculated, session, painter } = report;
    const isMp = session.format === "mp";
    const { title } = isMp ? mpKind : kinds.datum;
    const subtitle = isMp ? "胜一桌 2 MP，平一桌 1 MP" : "";
    const rowHeight = 14;
    const headerHeight = 19;
    const gridTop = contentTop - 21;
    const rowsPerPage = Math.floor((gridTop - contentBottom - headerHeight) / rowHeight) - 1;
    const rosterHeight = 13;
    const rosterPerPage = 4 * Math.floor((gridTop - contentBottom - headerHeight) / (4 * rosterHeight));
    const playerRows = calculated.tables.flatMap((table) => seats.map((seat) => {
      const northSouth = seat === "N" || seat === "S";
      if (isMp) {
        const mp = northSouth ? table.nsMp : table.ewMp;
        return [table.table, seat, table.roster[seat], table.mpTop ? mp : "",
          table.mpTop ? `${(100 * mp / table.mpTop).toFixed(2)}%` : ""];
      }
      const imp = northSouth ? table.nsImp : table.ewImp;
      return [
        table.table, seat, table.roster[seat], table.played ? signed(imp) : "",
        table.played ? victoryPoints(imp, session.boardCount) : "",
      ];
    }));
    const inSamePage = calculated.tables.length <= 10 && calculated.boards.length <= rowsPerPage;
    const datumWidth = inSamePage ? 462 : width;
    const fixedColumns = [
      { label: "牌号", width: 44 },
      { label: isMp ? "满分 MP" : "Datum", width: 57 },
      { label: "有效", width: 40 },
    ];
    const fixedWidth = fixedColumns.reduce((sum, column) => sum + column.width, 0);
    const maxTableColumns = Math.floor((datumWidth - fixedWidth) / 32);
    const tableGroups = batches(calculated.tables, maxTableColumns);
    const boardGroups = batches(calculated.boards, rowsPerPage);
    const playerColumns = [
      { label: "桌号", width: 37 },
      { label: "方向", width: 38 },
      { label: "姓名", width: 89, align: "left" },
      { label: isMp ? "MP" : "IMP", width: 53, signed: !isMp },
      ...(isMp ? [{ label: "MP %", width: 67 }]
        : session.boardCount === 24 ? [{ label: "换算 VP", width: 67 }] : []),
    ];

    function drawPlayerRows(page, x, players) {
      painter.write(page, "个人总成绩", x, contentTop - 5, 12, { limit: 240, ink: "pine" });
      let y = painter.row(page, x, gridTop, headerHeight, playerColumns, [], { header: true });
      players.forEach((player) => {
        y = painter.row(page, x, y, rosterHeight, playerColumns, player, { shaded: player[0] % 2 === 0 });
      });
    }

    tableGroups.forEach((tableGroup) => {
      const tableWidth = Math.min(56, (datumWidth - fixedWidth) / tableGroup.length);
      const columns = fixedColumns.concat(tableGroup.map((table) => ({
        label: `${table.table} 桌`, width: tableWidth, signed: !isMp,
      })));
      boardGroups.forEach((boardGroup) => {
        const page = addPage(report, title, subtitle);
        painter.write(page, isMp ? "各副南北 MP" : "各副 Datum 与南北 IMP",
          margin, contentTop - 5, 12, { ink: "pine" });
        let y = painter.row(page, margin, gridTop, headerHeight, columns, [], { header: true });
        boardGroup.forEach((board) => {
          const values = [board.board, (isMp ? board.mpTop : board.datum) ?? "",
            board.records.filter((record) => record.score !== null).length];
          for (const table of tableGroup) {
            const record = board.records[table.table - 1];
            values.push(isMp ? record?.nsMp ?? "" : signed(record?.imp));
          }
          y = painter.row(page, margin, y, rowHeight, columns, values, { shaded: board.board % 2 === 0 });
        });
        const totals = isMp ? tableGroup.map((table) => table.mpTop ? table.nsMp : "")
          : tableGroup.map((table) => table.played ? signed(table.nsImp) : "");
        painter.row(page, margin, y, rowHeight, columns,
          ["全场", isMp ? "合计 MP" : "合计 IMP", "", ...totals], { total: true });
        if (inSamePage) drawPlayerRows(page, margin + datumWidth + 18, playerRows.slice(0, rosterPerPage));
      });
    });
    const remaining = inSamePage ? playerRows.slice(rosterPerPage) : playerRows;
    batches(remaining, rosterPerPage).forEach((players) => {
      drawPlayerRows(addPage(report, title, subtitle), margin, players);
    });
  }

  function drawComparison(report) {
    const { painter, calculated } = report;
    const rosterByTable = new Map(calculated.tables.map((table) => [table.table, table.roster]));
    const columns = [
      { label: "桌号", width: 38 },
      { label: "方向与牌手", width: 235, align: "left" },
      { label: "庄家", width: 44 },
      { label: "定约", width: 62 },
      { label: "首攻", width: 49 },
      { label: "结果", width: 55 },
      { label: "南北得分", width: 65 },
      { label: "东西得分", width: 65 },
      { label: "较 Datum", width: 74, signed: true },
      { label: "南北 IMP", width: 77, signed: true },
    ];
    const rowHeight = 15;
    const captionHeight = 21;
    const headerHeight = 20;
    const boardGap = 15;
    const maxRows = Math.floor((contentTop - contentBottom - captionHeight - headerHeight) / rowHeight);
    let page;
    let top;
    let boardBlocks = 0;

    calculated.boards.forEach((board) => {
      batches(board.records, maxRows).forEach((records, segment) => {
        const boardHeight = captionHeight + headerHeight + records.length * rowHeight;
        if (!page || boardBlocks >= 3 || top - boardHeight < contentBottom) {
          page = addPage(report, kinds.comparison.title);
          top = contentTop;
          boardBlocks = 0;
        }
        const caption = `第 ${board.board} 副${segment ? "（续）" : ""}　 ${seatNames[board.dealer] || ""}发牌　 ${vulnerabilityNames[board.vulnerability] || ""}`;
        painter.write(page, caption, margin, top - 7, 13.2, { limit: 560, ink: "pine" });
        painter.write(page, `Datum ${board.datum ?? "-"}`, margin + width - 120, top - 7, 12, {
          limit: 120, align: "right", ink: "pine",
        });
        let y = painter.row(page, margin, top - captionHeight, headerHeight, columns, [], { header: true });
        records.forEach((record) => {
          const roster = rosterByTable.get(record.table) || {};
          const players = seats.filter((seat) => roster[seat]).map((seat) => `${seat} ${roster[seat]}`).join("　");
          const score = record.score;
          y = painter.row(page, margin, y, rowHeight, columns, [
            record.table, players, record.declarer, record.contract, record.lead,
            score === null ? "未打" : record.result,
            score !== null && score >= 0 ? score : "",
            score !== null && score <= 0 ? -score : "",
            signed(record.delta), signed(record.imp),
          ], { shaded: record.table % 2 === 0 });
        });
        top = y - boardGap;
        boardBlocks += 1;
      });
    });
  }

  function fileName(session, kind) {
    const base = String(session.title || "桥协周常")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-").replace(/[. ]+$/u, "").trim().slice(0, 90);
    const template = kind === "datum" && session.format === "mp" ? mpKind : kinds[kind];
    return `${base || "桥协周常"}-${template.suffix}.pdf`;
  }

  async function create(session, calculated, kind) {
    if (!kinds[kind]) throw new Error("无法识别 PDF 类型。");
    if (!calculated.canExport) throw new Error("请先处理待确认或有误的成绩。");
    const [pdf, fontkit, fontBytes] = await loadAssets();
    const doc = await pdf.PDFDocument.create();
    const template = kind === "datum" && session.format === "mp" ? mpKind : kinds[kind];
    doc.setTitle(`${session.title || "桥协周常"} ${template.title}`);
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(fontBytes, { subset: false });
    const latinFont = await doc.embedFont(pdf.StandardFonts.Helvetica);
    const painter = makePainter(doc, pdf, font, latinFont);
    const report = { doc, painter, session, calculated };
    if (kind === "datum") drawDatum(report);
    else drawComparison(report);
    footer(report);
    await Promise.all(painter.pending);
    return new Blob([await doc.save()], { type: "application/pdf" });
  }

  async function download(session, calculated, kind) {
    const blob = await create(session, calculated, kind);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName(session, kind);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  globalThis.BridgeReports = Object.freeze({ create, download });
})();
