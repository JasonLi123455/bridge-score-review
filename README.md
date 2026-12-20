# 桥协周常计分 · Bridge Score Review

从纸质桥牌成绩单到可分享的成绩报告。负责人可以批量拍照或手动录入，逐桌核对有疑问的记录，再导出成绩和逐副对比 PDF。网页在本机运行，浏览器负责识别和算分。

**一笔容易漏掉的错误**　下图第 1 副是双方无局，北家主打 4♠，正好完成。手写分填了 400，定约换算是 420。页面把矛盾标出来，负责人可以对照原表，判断哪一栏需要修正。

![虚构场次的核验界面。第一副手写分与定约得分相差 20 分，下方列出各桌的逐副 IMP。](docs/demo.png)

## 本地试用

使用 Node.js 24 和支持 WebAssembly 的现代浏览器。仓库包含前端、识别模型和 PDF 字体，无需安装 npm 依赖或申请 OCR 服务密钥。

```sh
git clone https://github.com/JasonLi123455/bridge-score-review.git
cd bridge-score-review
node server.mjs
```

打开 [http://127.0.0.1:8787](http://127.0.0.1:8787)，保持终端运行。按 Ctrl+C 停止。若端口已占用，可设置环境变量 `BRIDGE_PORT`。

1. 点击「打开草稿」，选择 [examples/demo.json](examples/demo.json)。这份虚构样例有 3 桌、4 副、11 条成绩。打开前请备份当前草稿。
2. 点击「只看优先项」。第 1 桌第 1 副特意写错了手写分，将 `400` 改成 `420`，再点「显示全部牌副」。
3. 逐桌点击「确认本桌（含空行）」。第 3 桌第 3 副为全不叫，记 0 分。第 4 副未打，留空，不参与比较。
4. 下载「Datum PDF」和「逐副对比 PDF」。按默认规则，三桌南北 IMP 合计分别为 **+5、−2、−3**。修改已确认的成绩，该桌需要重新核验。

## 从照片到成绩

- **定位与识别**　支持 1–8 桌、每桌 1–24 副。批量照片从当前桌起依次分配。定位针对固定版式的 24 行纸表设计，先检查格线和印刷牌号，失败时尝试两个定位模型。也可在「照片编辑」中校准四角或手录。
- **复核**　PP-OCRv5 和 PP-OCRv6 交叉识别。专项手写模型提供补充判断，不直接改写定约、庄家或结果。手写分冲突、缺失字段和可疑读数可优先核验。若有 PBN 牌谱，还能检查首攻归属并参考双明手分析。所有提示都需要人工判断。
- **录入**　定约支持 `4S`、`3NT`、`5DX`、`5DXX` 和 `AP`。结果用 `=`、`+1` 或 `-2`。首攻可空，`HX` 表示红桃小牌。手写分从南北视角填写，东西得分填负数。
- **计分**　IMP 按各桌得分与本副基准分（Datum）的差值换算。默认取有效成绩平均并舍入到十位，可设置达到指定桌数后各去掉一个最高分和最低分。切换为 MP 时，每胜一桌得 2 分，平局得 1 分，单桌不计 MP。

## 部署与数据

默认使用本机回环地址。草稿自动保存在当前浏览器，可下载 JSON 备份。启用共享链接后，草稿和用于复核的照片会写入主机的 `drafts/`，持有链接并能连接主机的人可以查看和修改。旧版本保存时会触发冲突提示。可设置 `BRIDGE_SHARED_DRAFTS=0` 关闭此功能。

**局域网协作**　只在可信网络中将 `BRIDGE_HOST` 设为 `0.0.0.0`，手机打开终端显示的局域网地址。服务无账号登录和 HTTPS，请勿暴露到公网。可选的 Windows 图形启动器也会监听局域网。在已安装 Node.js 24 和 .NET Framework 4.x 的 64 位 Windows 上，从仓库根目录运行以下命令构建。脚本会将本机的 `node.exe` 复制到 `runtime/`。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\launcher\build.ps1
.\BridgeScoreLauncher.exe
```

**可选的原生表格导出**　两份 PDF 可独立生成。三文件 ZIP 还需要 Windows 主机、WPS 表格和匹配的原版模板。仓库不提供内部模板。有权使用模板的用户可把 `计分表_empty.xls` 放到仓库根目录，或用 `BRIDGE_TEMPLATE` 指定路径，再启动服务。导出脚本在副本中保留原生 `.xls` 格式。

## 代码与验证

| 入口 | 作用 |
| --- | --- |
| [photo-grid.js](dist/photo-grid.js) · [ocr.js](dist/ocr.js) | 表格定位、透视矫正与字段识别 |
| [app.js](dist/app.js) · [bridge-logic.js](dist/bridge-logic.js) | 核验流程、草稿、牌谱检查 |
| [scoring.js](dist/scoring.js) · [reports.js](dist/reports.js) | 定约得分、Datum、IMP、MP 与 PDF |
| [server.mjs](server.mjs) · [native_export.ps1](native_export.ps1) | 静态文件、共享草稿版本检查与 WPS 导出 |

在根目录运行 `node --test`。测试使用[虚构牌例](test/scoring.test.cjs)，覆盖局况、加倍、空行、全不叫、舍入、MP 平局、确认状态和首攻检查。示例用于验证核验与导出流程，不能据此估计真实手写识别准确率。

项目源于桥协的周常计分工作。项目发起人提出业务规则、核验需求和测试问题，并根据实际使用反馈调整方案。OpenAI Codex 协助实现、调试、模型训练与测试。仓库不含参赛者照片、名单、历史成绩或训练样本。模型来源和第三方组件说明见 [依赖与模型](docs/dependencies.md)。
