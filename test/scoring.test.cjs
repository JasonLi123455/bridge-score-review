const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const scoring = require('../dist/scoring.js');

// 虚构牌例，所有原始分均从南北视角计算。
const game = { board: 1, table: 1, contract: '3NT', declarer: 'N', result: '=', confirmed: true };

test('局况、庄家方向和加倍影响定约得分', () => {
  const { scoreDuplicate } = scoring;
  assert.equal(scoreDuplicate(1, '4S', 'S', '='), 420);
  assert.equal(scoreDuplicate(2, '4S', 'S', '='), 620);
  assert.equal(scoreDuplicate(3, '3NT', 'W', '+1'), -630);
  assert.equal(scoreDuplicate(1, '5DX', 'E', '-3'), 500);
  assert.equal(scoreDuplicate(4, '5DXX', 'N', '-2'), -1000);
});

test('全不叫按零分计入 Datum，空行不参与比较', () => {
  const result = scoring.calculateResults({ boardCount: 1, tableCount: 3 }, [
    game,
    { board: 1, table: 2, contract: 'AP', confirmed: true },
    { board: 1, table: 3 },
  ]);
  const [board] = result.boards;
  assert.equal(board.datum, 200);
  assert.deepEqual(board.records.map(r => r.score), [400, 0, null]);
  assert.deepEqual(board.records.map(r => r.imp), [5, -5, null]);
  assert.equal(result.playedCount, 2);
  assert.equal(result.unplayedCount, 1);
});

test('自适应 Datum 只数有效成绩，达到阈值后各去掉一个极值', () => {
  const scores = [140, -110, 50, null];
  assert.equal(scoring.calculateDatum(scores, 'trim', 4), 30);
  assert.equal(scoring.calculateDatum(scores, 'trim', 3), 50);
  assert.equal(scoring.calculateDatum([-20, -30]), -30);
  assert.equal(scoring.calculateDatum([null, null]), null);
});

test('MP 并列各得一分，南北与东西得分互补', () => {
  const result = scoring.calculateResults({ boardCount: 1, tableCount: 3, format: 'mp' }, [
    game,
    { ...game, table: 2, declarer: 'S' },
    { ...game, table: 3, result: '-1' },
  ]);
  assert.equal(result.boards[0].mpTop, 4);
  assert.deepEqual(result.tables.map(t => [t.nsMp, t.ewMp]), [[3, 1], [3, 1], [0, 4]]);
});

test('手写分冲突触发提示，待确认或赢墩数越界时禁止导出', () => {
  const check = changes => scoring.calculateResults({ boardCount: 1, tableCount: 1 }, [{ ...game, ...changes }]);
  const pending = check({ writtenScore: '430', confirmed: false });
  assert.equal(pending.issues[0].severity, 'warning');
  assert.equal(pending.boards[0].records[0].score, 400);
  assert.equal(pending.canExport, false);
  assert.equal(check({ result: '+5' }).canExport, false);
  assert.equal(check({ writtenScore: '400' }).canExport, true);
});

test('PBN 按首攻方持牌核对花色，允许小牌 X 和空首攻', () => {
  // 为浏览器脚本提供资源基址，纯规则测试无需启动双明手 worker。
  const script = require.resolve('../dist/bridge-logic.js');
  const context = { BridgeScoring: scoring, URL, document: { currentScript: { src: 'https://example.org/bridge-logic.js' } } };
  runInNewContext(readFileSync(script, 'utf8'), context);
  const { parsePbn, checkRecord } = context.BridgeLogic;
  const deals = parsePbn('[Board "1"]\n[Deal "N:AKQJT98765432... .AKQJT98765432.. ..AKQJT98765432. ...AKQJT98765432"]');
  const warnings = lead => checkRecord({ ...game, lead }, deals);
  assert.equal(warnings('').length, 0);
  assert.equal(warnings('HX').length, 0);
  assert.equal(warnings('CX').length, 1);
});
