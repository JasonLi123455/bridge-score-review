# 模型与第三方组件

网页从 [dist/vendor](../dist/vendor) 加载模型和浏览器运行库。运行时无需访问下列来源。以下说明随仓库中的依赖版本提供，各组件的授权条款见对应文件。

## 图像识别

| 组件 | 用途与来源 |
| --- | --- |
| PP-OCRv5 mobile | 英文识别模型，使用 [RapidOCR v3.10.0 发布的 ONNX 文件](https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/en_PP-OCRv5_rec_mobile.onnx)。`char-dict.json` 基于模型元数据中的字符表生成。 |
| PP-OCRv6 tiny | 为核心字段提供第二次识别。[模型版本、字典转换及校验值](../dist/vendor/paddle/PP-OCRv6-TINY-SOURCE.txt) · [PaddleOCR 许可](../dist/vendor/paddle/PADDLEOCR-LICENSE.txt) |
| ONNX Runtime Web 1.22.0 | 通过 WebAssembly 在浏览器执行推理。[许可](../dist/vendor/paddle/ONNXRUNTIME-LICENSE.txt) · [第三方声明](../dist/vendor/paddle/ONNXRUNTIME-THIRD-PARTY.txt) |
| 专项手写模型 | 四个小型卷积网络分别读取定约、庄家、首攻和结果。训练使用开发组的裁切栏位及基于 UJI Pen Characters 生成的合成样本。[数据署名、处理方法与模型校验值](../dist/vendor/specialist/SOURCE.txt) |
| 成绩区域定位 | 两个角点热图模型在几何定位无法确认时，分别给出正常与增强裁切场景的候选区域。[训练与用途](../dist/vendor/alignment/SOURCE.txt) |

`en_PP-OCRv5_rec_mobile.onnx` 的 SHA-256 为 `C3461ADD59BB4323ECBA96A492AB75E06DDA42467C9E3D0C18DB5D1D21924BE8`。

模型输出供人工核验。浏览器成功运行推理只能说明文件可以加载和执行。实际效果还会受到字迹、版式、光照和拍摄角度等因素影响。

## 牌谱核验与 PDF

- 双明手分析使用 bridge-dds 1.4.0 及内嵌 DDS。[来源](../dist/vendor/dds/NOTICE.txt) · [bridge-dds 许可](../dist/vendor/dds/bridge-dds-LICENSE.txt) · [DDS 许可](../dist/vendor/dds/DDS-LICENSE.txt)
- PDF 排版使用 [pdf-lib](../dist/vendor/pdf-lib-LICENSE.txt) 和 [fontkit](../dist/vendor/pdf-fontkit-LICENSE.txt)。中文字体使用 [Noto Sans SC](../dist/vendor/pdf-noto-sans-sc-OFL.txt)。
- Node.js、Windows、WPS 表格以及原生导出使用的内部表格模板均不随仓库分发。
