# Model Training 详解

[返回 FAQ LLM 案例总览](Design%20a%20FAQ%20LLM.md)

## 一、怎么训练 FAQ LLM？

大多数情况下，你不需要从头训练。

对于 FAQ Bot，正确的路径通常如下。

Base Model（如 Qwen / Gemma）

(可选) Continued Pre-training

SFT Fine-tuning　·　你的主要工作在这里

(可选) DPO / RL

### SFT 是什么？

SFT（Supervised Fine-Tuning，监督微调）是在预训练模型的基础上，用「输入 + 参考回答」样本继续训练。这里的监督信号就是参考回答。FAQ 的训练输入可以包含系统指令、用户问题和 RAG 检索到的文档，参考回答由人工编写、审核，或由教师模型生成后再筛选。

训练时，模型在给定输入和参考回答前文的条件下预测下一个 token，这叫 **teacher forcing**。常见做法是屏蔽系统指令、用户问题和检索文档上的 loss，只对助手机器人参考回答的 token 计算交叉熵并更新参数。可以更新整个模型，也可以用 **LoRA** 冻结底座，只更新少量适配器参数。SFT 描述训练目标，LoRA 决定更新哪些参数，两者可以一起用。

例如，训练输入包含问题「签收后没收到货怎么办？」和文档「签收后 7 天内可在订单页申请售后」。参考回答可以是「请在签收后 7 天内，到订单页申请『未收到货』售后」，并附上政策来源。再加入一条证据不足的样本，让模型练习追问或转人工。线上政策从 7 天改成 14 天时，更新 RAG 索引，并用新旧政策对照样本检查模型是否遵循当前证据。

在 FAQ 系统里，SFT 负责训练回答行为，例如如何引用、如何组织答案、何时追问。RAG 负责在推理时提供可更新的事实。用独立的评测集比较微调前后的准确率、引用正确率和拒答表现。

### 经典 Agent 产品开发周期

POC　用 Pro / Flash 模型 + 好 prompt 验证可行性

批量测试　在几百到几千条数据上跑测试

建 Eval　建立端到端评测（从用户问题到最终回答整体打分），确认质量达标

Fine-tune　蒸馏到 Lite 模型，或训练 1B 级分类器

重新 Eval　确认小模型质量接近大模型

部署　上线生产环境

模型档位（Pro / Flash / Lite）：Pro 是能力最强的旗舰模型，数百 B 到数 T 参数，自部署要多机多卡；Flash 是几十 B 到一百多 B 的中档模型，单机就能跑；Lite 是 10B 左右及以下的小模型。具体型号见第三节。

蒸馏（Distillation）：用教师模型（能力最强的大模型，如 Pro 级别）生成答案，再用这些数据训练小模型，让小模型学会大模型的回答方式。

1B 级分类器只做判断，不生成回答，例如判断问题属于哪类 FAQ、能不能自动回答、要不要转人工。

## 二、怎么挑选训练数据？

### 数据来源

**人工 curated Q&A 对　·　质量 5/5　·　获取难度 高**

适用场景　核心 FAQ, golden set

**生产流量采样　·　质量 4/5　·　获取难度 中**

适用场景　反映真实用户需求

**合成问题（教师模型读文档出题）　·　质量 3/5　·　获取难度 低**

适用场景　扩充规模，覆盖边缘 case

**蒸馏答案（教师模型结合文档作答）　·　质量 4/5　·　获取难度 低**

适用场景　SFT 主要数据源

**用户反馈数据　·　质量 3/5　·　获取难度 需上线后收集**

适用场景　迭代改进；点赞点踩信号稀疏、有偏，要清洗后再用

### Golden Set 样例（人工标注）

```json
{
  "system": "你是某电商平台的客服助手，只根据检索到的文档回答。",
  "context": "[售后政策] 订单显示已签收但未收到货的，用户可在签收后 7 天内到订单页申请「未收到货」售后，客服 24 小时内处理。",
  "user": "我的订单显示已签收，但我没收到包裹怎么办?",
  "assistant": "很抱歉给您带来困扰，建议按以下步骤处理：\n1. 先确认是否被家人、门卫或快递柜代收...\n2. 联系快递员核实投递位置...\n3. 如仍未找到，可在签收后 7 天内到订单页申请「未收到货」售后，我们会在 24 小时内处理。"
}
```

> 下例用于展示样本结构。参考答案前两步缺少文档依据。用作训练样本前，可补充支持材料或删去这两步。正式评测用的 Golden Set 应单独留出。

样例里带上检索到的文档（context），答案中的政策（7 天、24 小时）都来自文档。这样 SFT 学到的是"照文档回答"。如果样例不带文档，模型会把政策背下来，政策一改就答错。

### 合成与蒸馏流程

用教师模型阅读文档，生成用户可能会问的问题，覆盖不同问法和复杂度。

用同一个教师模型结合对应文档，为每个问题生成多个候选答案（如 10 个）。

用 reward model（专门给答案打分的模型）、LLM judge（用大模型按评分标准打分）或人工给候选答案打分，只保留得分最高的。这一步叫 Rejection Sampling。

### 数据质量控制

准确性　答案必须可被文档验证

多样性　覆盖不同问法、不同复杂度

一致性　风格统一、格式规范

时效性　定期更新过时的 Q&A 对

### 数据规模参考

**Prompt Engineering（不训练）　·　数据量 0**

只写好 system prompt + RAG

**SFT　·　数据量 几千到几万条**

FAQ Bot 的常见量级；通用指令模型会用到百万条

**DPO　·　数据量 几千到几万个偏好对**

每个偏好对是同一问题的一好一差两个答案

**在线 RL　·　数据量 几千到几万条 prompt**

答案由模型在训练中自己生成，再由奖励信号打分

**Continued Pre-training　·　数据量 数十亿 tokens 量级**

大量领域文档；一个公司的 FAQ 知识库通常远小于这个量级

注：以上是量级估计，实际取决于任务难度和数据质量。

## 三、怎么选择 Model？

### 主流开源模型对比

> 以下型号、许可证、参数规模与延迟均为原笔记的第三方汇总和量级估计。选型时请核对官方模型卡与 LICENSE，并按自己的输入长度、并发和硬件压测。

规模按总参数 / 激活参数列出。

### Pro 档

**Kimi K3.1 Pro　·　Moonshot AI**

规模　~2.8T MoE / ~104B
License　自定义 Kimi K3.1-Pro License
1M context，支持图片输入；权重约 1.5TB

**Qwen3.8-Max　·　阿里**

规模　~2.4T MoE / ~95B
License　自定义 Qwen3.8-Max License（大型 AI 服务需另签协议）
开源权重仅文本，context 短于 API 版

**Muse Spark Open　·　Meta**

规模　~816B MoE / ~42B
License　自定义 Muse Model License（产品需署名）
Muse Spark（托管 API，闭源）的开源权重版；1M context；自部署需数百 GB 显存

**GLM-5.3　·　智谱 Z.ai**

规模　~750B MoE / ~40B（激活参数各来源说法不一）
License　自定义 GLM-5.3 License（年收入超 100 亿美元需安全审查）
coding 能力强

**DeepSeek V4.1 Flash　·　Pro（性价比）　·　DeepSeek**

规模　~550B MoE / 8-16B
License　MIT
名字里的 Flash 是厂商产品名，按规模属于本文的 Pro 档；激活参数小，性价比最好；1M context，支持图片输入

### Flash 档

**gpt-oss-120b　·　OpenAI**

规模　117B MoE / 5.1B
License　Apache 2.0
单卡 80GB 可跑，tool use 强

**Qwen3.8-27B　·　阿里**

规模　27B Dense
License　Apache 2.0
自部署最常用之一

**Gemma 4 26B-A4B / 31B　·　Google**

规模　25B MoE / 3.8B；31B Dense
License　Apache 2.0
自部署最常用之一，支持图片输入

### Lite 档

**Qwen3.5-9B　·　阿里**

规模　9B Dense
License　Apache 2.0
原生多模态，4bit 量化约 6GB 显存；微调生态成熟

**gpt-oss-20b　·　OpenAI**

规模　21B MoE / 3.6B
License　Apache 2.0
16GB 显存可跑，激活参数小，速度快

**Gemma 4 E4B　·　Google**

规模　~4B 级
License　Apache 2.0
端侧 / 低成本部署

**Llama 3.1-8B　·　Meta**

规模　8B Dense
License　Llama License
微调教程和工具最多

### 部署与数据说明

Pro 档模型自部署需要多机多卡（数百 GB 到数 TB 显存），通常离线当教师模型或 LLM judge 用，或者直接调托管 API。

规模和 License 数据来自第三方汇总，部分来源对不上，使用前以 Hugging Face model card 和 LICENSE 文件为准。数据截至 2026-11。

### 决策矩阵

**原型验证 / offline（合成数据、教师模型、LLM judge）**

推荐模型　Pro：Kimi K3.1 Pro / Muse Spark Open / GLM-5.3 / DeepSeek V4.1 Flash（托管 API 或自部署）
原因　质量最高，不在乎延迟

**FAQ Bot 生产（质量优先）**

推荐模型　Fine-tuned Lite（Qwen3.5-9B）或 Flash（Qwen3.8-27B / Gemma 4）
原因　质量和延迟兼顾；有文档 grounding 时，小模型的幻觉率不一定比旗舰高（可参考 Vectara 幻觉榜）

**高吞吐分类任务**

推荐模型　Fine-tuned 1B 级分类器（如 Qwen3.5-0.8B / 2B + 分类头）
原因　十毫秒级延迟，单卡可扛数百 QPS（量级估计）

**多模态（图片+文本）**

推荐模型　Lite：Qwen3.5-9B；Flash：Gemma 4；Pro：Kimi K3.1 Pro / DeepSeek V4.1 Flash
原因　原生支持图片输入

**纯 RAG（不微调）**

推荐模型　Pro / Flash 托管 API + 好 prompt
原因　上线最快

### 延迟参考

Pro　·　Kimi K3.1 Pro / GLM-5.3（托管 API，reasoning 开启）
延迟（单并发）　TTFT 秒级；高 reasoning effort 时首个答案 token 可达 10s+
只适合离线或者对延迟不敏感的场景

Flash　·　gpt-oss-120b / Gemma 4 26B-A4B（MoE，H100 级 GPU 自部署）
延迟（单并发）　TTFT ~100-200ms，ITL ~5-10ms
激活参数小，MoE decode 快

Flash　·　Qwen3.8-27B（Dense，H100 级 GPU 自部署）
延迟（单并发）　TTFT ~150-300ms，ITL ~10-15ms
Dense 模型每个 token 都要算全部参数

Lite　·　Qwen3.5-9B / Llama 3.1-8B（H100 级 GPU 自部署）
延迟（单并发）　TTFT 百毫秒以内，ITL ~5-8ms
微调后最常见的生产形态

1B 级分类器
延迟（单并发）　~10-40ms
只做一次 forward，不需要 decode

以上延迟是量级估计，实际数字取决于 GPU、量化、batch 和 prompt 长度，上线前要在自己的硬件上压测。API 数字含网络、排队和 reasoning 时间，不能和自部署的 ms 级数字直接比较。

### 选择逻辑

你的 FAQ Bot 有多少流量？

低流量（内部工具） → 直接用 Pro / Flash + RAG，无需微调

中流量 → Fine-tuned Flash 或 Lite

高流量（面向用户） → 从 Pro 蒸馏到 Lite，或 1B 级分类器 + Lite 生成模型

## 四、Continued Pre-training vs Post-training (SFT / DPO / RL)

### 核心区别

**Continued Pre-training (CPT)**

教什么　领域知识、领域词汇

数据　领域文档原文

训练目标　对全文每个 token 算 next-token loss

成本　远低于预训练，但比 SFT 高一到两个数量级

主要风险　灾难性遗忘（忘掉通用能力）

**SFT**

教什么　回答格式、风格、指令遵循

数据　监督答案（问题 + 参考回答）

训练目标　同样的 next-token loss，只在 response 上算

成本　低（几小时到几天，可用 LoRA）

主要风险　过拟合，天花板是数据质量

**DPO**

教什么　在两个答案里偏向更好的那个

数据　偏好对（同一问题的好答案和差答案）

训练目标　偏好分类目标：提高好答案相对差答案的概率，同时不偏离参考模型太远

成本　和 SFT 接近；不需要单独训练 reward model，训练中也不用采样

主要风险　偏好数据有噪声时会学偏

**在线 RL（PPO / GRPO）**

教什么　优化能打分但难示范的目标

数据　prompt + 奖励信号（reward model、规则或 LLM judge 打分）

训练目标　模型在训练中自己采样回答，按奖励更新

成本　最高：训练中要在线生成，还要维护奖励来源

主要风险　训练不稳定；reward hacking（模型钻奖励的漏洞拿高分）

LoRA：只训练少量附加的低秩参数，底座权重不动，训练和存储成本都低，一个底座可以挂多个任务的 adapter。

DPO 把"先训 reward model、再用 RL 优化"简化成直接在偏好对上做分类式训练（DPO 原论文），所以成本接近 SFT。在线 RL 的模型会在训练中探索新回答，有机会超过示范数据的水平，代价是工程复杂度最高。

### 什么时候用什么？

领域术语多、模型不认识，且有大量未标注的领域文档
建议　CPT → SFT　·　先让模型吸收词汇和概念

模型已经懂领域，只需调整回答方式
建议　SFT only　·　不需要注入新知识

SFT 之后还想提升，能收集到好坏答案的对比
建议　SFT + DPO　·　成本接近 SFT

目标可以自动打分（如是否引用了文档、该转人工时是否转了）
建议　SFT + 在线 RL　·　能超过示范数据，但成本最高

快速上线、最小投入
建议　RAG + Prompt（不训练）　·　根本不需要 fine-tune

靠训练往模型里写新事实效果差，有研究发现用模型没见过的知识做 SFT 还会增加幻觉（Gekhman et al., 2024）。CPT 适合补词汇和概念，具体事实交给 RAG。另外两点：CPT 要混入一部分通用数据来缓解遗忘；知识一更新就得重训，对政策经常变的客服场景很不划算。

绝大多数 FAQ Bot 不需要 CPT，用 RAG + SFT 就够了。

因为 FAQ Bot 的知识来自文档（通过 RAG 提供），模型本身不需要"记住"所有内容。SFT 只需要教模型：如何理解问题、如何利用检索到的文档、如何格式化回答。
