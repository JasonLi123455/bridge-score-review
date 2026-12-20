import loadDds from "./vendor/dds/dds.mjs";

let moduleReady;

function solveTable(module, cards) {
  const deal = module._malloc(80);
  const result = module._malloc(20 * 4);
  try {
    module.stringToUTF8(cards, deal, 80);
    const status = module.ccall("CalcDDtablePBN", "number", ["number", "number"], [deal, result]);
    if (status !== 1) throw new Error(`DDS ${status}`);
    return Array.from({length: 5}, (_, strain) => Array.from({length: 4}, (_, direction) =>
      module.getValue(result + (strain * 4 + direction) * 4, "i32")));
  } finally {
    module._free(result);
    module._free(deal);
  }
}

self.addEventListener("message", async ({data: boards}) => {
  let activeBoard;
  try {
    moduleReady ??= loadDds().then((module) => {
      module.ccall("SetMaxThreads", null, ["number"], [1]);
      return module;
    });
    const module = await moduleReady;
    for (const {board, cards} of boards) {
      activeBoard = board;
      self.postMessage({board, table: solveTable(module, cards)});
    }
    self.postMessage({done: true});
  } catch (error) {
    console.warn(error);
    self.postMessage({error: activeBoard === undefined
      ? "双明手分析组件初始化失败。" : `PBN 第 ${activeBoard} 副双明手分析失败。`});
  }
});
