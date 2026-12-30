# Design NotebookLM

*Chief AI, Google*

## 专题笔记

- [Source-grounding](Source-grounding.md) — 引用为什么不等于没有幻觉，七种方案的实现、成本和组合方式。
- [RAG vs Long Context](RAG%20vs%20Long%20Context.md) — 路由选择、来源矛盾、Speculative RAG 打分细节和 prompt injection 防御。
- [Evaluation](Evaluation.md) — Offline / online eval、LLM Judge 校准、A/B test 和 data flywheel。

**相关案例：** [Daily Briefing](Daily%20Briefing%20system%20design.md) — 每天为每位用户生成一期私人播客，重点是 TTS 成本、共享音频和早高峰。

**一句话概括：** 用户上传自己的资料，系统只依据这些资料回答问题并给出引用，还能把资料变成一段两位 AI 主持人的播客。核心是 **source grounding**：每句话都能追溯到原文的具体位置。

## 目录

1. [面试题](#一面试题)
2. [需求、目标与指标](#二需求目标与指标)
3. [High-level Diagram](#三high-level-diagram)
4. [规模与延迟估算](#四规模与延迟估算)
5. [Ingestion Pipeline](#五ingestion-pipeline)
6. [Grounded Q&A](#六grounded-qa)
   - [专题：Parallel Sub-queries 与 Speculative RAG](#67-专题parallel-sub-queries-与-speculative-rag)
7. [引用怎么对应到 PDF 坐标](#七引用怎么对应到-pdf-坐标)
8. [Audio Overview](#八audio-overview)
9. [Anti-hallucination](#九anti-hallucination)
10. [Evaluation 与 Data Flywheel](#十evaluation-与-data-flywheel)
11. [隔离、存储与 GPU 调度](#十一隔离存储与-gpu-调度)
12. [常见追问](#十二常见追问)
13. [分级与答题顺序](#十三分级与答题顺序)
14. [附录：题目原文](#附录题目原文)

## 一、面试题

设计一个类似 NotebookLM 的个人 AI 研究助手。用户把 PDF、Google Docs、文本等资料放进 notebook（每个最多 50 个来源），然后：

1. **Grounded Q&A**："Q3 报告怎么说利润率？"回答必须引用第 14 页。
2. **Audio Overview**：生成约 10 分钟的双人播客，讲解这些资料。

和普通 chatbot 的区别：它是一个**闭卷系统**，只能用用户上传的内容回答。资料里没有的，就要说没有。

题目描述里写的是"零幻觉"，但没有系统能保证这一点。可衡量的目标是成功指标中的**hallucination rate < 1%**，面试时应当主动说明。

## 二、需求、目标与指标

### Functional requirements

| # | 需求 |
| --- | --- |
| FR1 | 上传 PDF、Docx、txt、MD、音频（先转写），每个 notebook 最多 50 个来源 |
| FR2 | 只依据来源回答，找不到就拒答 |
| FR3 | 行内引用，点击后高亮原文位置 |
| FR4 | 生成约 10 分钟的双人播客 |
| FR5 | 让用户控制范围和重点，如"只讲财务风险" |
| FR6 | 支持 Web 和移动端 |

### Non-functional requirements

| 维度 | 目标 |
| --- | --- |
| **Scale** | 1,000 万活跃用户，2 PB 热存储，每天 100 万次音频请求 |
| **Latency** | 首 token < 800ms；100 页 PDF < 30 秒；10 分钟音频 < 3 分钟 |
| **Grounding** | 资料里没有的内容必须拒答 |
| **Attribution** | 每个事实声明都有引用 |
| **Privacy** | 用户 A 的资料绝不能被用户 B 检索到 |
| **Cost** | 在推理质量与 long context 成本、音频成本之间取得平衡 |

题目要求"每一句话"都有引用。实现时可以理解为**每个事实声明**：像"下面分三点说明"这种衔接句不需要来源。

### 指标

| 类型 | 指标 | 含义 |
| --- | --- | --- |
| **Business goal** | Weekly engaged users | 每周真正使用（提问或收听）的用户，不只是打开过 |
| **Success** | Audio completion rate | 播客被听完的比例 |
| | Follow-up questions | 用户是否继续追问 |
| | Citation click-through | 用户点击引用核实来源的比例 |
| **Guardrail** | Hallucination rate | 目标 < 1%，用 golden set 测 |
| | Answer correctness | 回答是否正确 |

两个容易误读的指标：

- **追问变多不一定是好事。** 可能是用户感兴趣，也可能是第一次没答好。要区分"深入追问"和"换个说法重问"。
- **Citation click-through 不能单独代表信任。** 点击也可能是因为怀疑。要和"引用是否正确"一起看。


## 三、High-level Diagram

![NotebookLM 系统设计图](images/notebooklm-architecture.png)

可编辑源文件：[notebooklm-architecture.excalidraw](images/notebooklm-architecture.excalidraw)，可在 [excalidraw.com](https://excalidraw.com) 中打开。

竖线左边是**线上系统**，右边是**持续改进的循环**。橙色是用户，蓝色是生成流程，绿色是数据，紫色是评测与迭代。

### 三条主要路径

| 路径 | 流程 | 特点 |
| --- | --- | --- |
| **上传资料** | user → data ingestion → RAG | 异步处理，目标是 100 页 PDF < 30 秒 |
| **问答** | user → generation → agent loop → RAG，再流式返回 | 实时，首 token < 800ms |
| **生成播客** | user → generation → agent loop → RAG → audio → storage | 长任务，< 3 分钟 |

`user → storage` 表示用户上传的原始文件会保存下来，也表示用户从这里读取生成好的音频。

### 每个组件做什么

| 组件 | 作用 |
| --- | --- |
| **data ingestion** | 把文件变成可检索、可引用的 chunk |
| **RAG** | 存放索引，并按问题找出相关 chunk |
| **generation** | 生成请求的入口：鉴权、区分问答与音频任务、排队 |
| **agent loop** | 规划检索、生成回答或剧本、检查依据 |
| **audio** | 把剧本转换为语音并拼接 |
| **storage** | 原始文件、解析结果、剧本、音频 |
| **logging → eval → iteration** | 记录、评测，再改进 RAG 和 agent loop |

## 四、规模与延迟估算

### 规模

| 项目 | 计算 | 结果 |
| --- | --- | --- |
| 原始文件 | 1,000 万 × 200 MB | 2 PB（不含副本） |
| 音频请求 | 100 万 / 86,400 秒 | 平均约 12 次/秒 |
| 音频时长 | 100 万 × 10 分钟 | 每天 1,000 万分钟 |
| 同时进行的 TTS 任务 | 12 次/秒 × 120 秒 | 平均约 1,400 个，峰值按 3 倍约 4,200 个 |
| 音频存储 | 10 分钟、64 kbps ≈ 4.8 MB | 每天约 4.8 TB |

结论：**音频的 GPU 是主要瓶颈**，不是存储。

### 问答延迟

| 步骤 | 耗时 |
| --- | --- |
| Query 处理 | 10ms |
| Hybrid search | 100ms |
| Rerank | 50ms |
| LLM 完整生成 | 2s |
| **合计** | **约 2.2s** |

2.2 秒是**完整回答**的时间，800ms 是**首 token** 的要求，两者不矛盾。检索用掉 160ms 后，留给 LLM 出首 token 的时间约 640ms。

**Long context 会威胁这个目标。** 把约 10 万 token 放进 prompt，prefill（处理输入）可能就需要数秒。所以要用 **prefix caching**：notebook 的资料固定放在 prompt 前面，第一次计算后缓存，后续提问复用。缓存未命中时，先走 RAG。

### 音频延迟

汇总 50 份文档（20s）→ 写剧本（30s）→ 并行 TTS（2 分钟）≈ 170 秒，刚好在 3 分钟内，几乎没有余量。所以需要提前生成文档摘要，并边生成边播放。

## 五、Ingestion Pipeline

| 步骤 | 做什么 | 为什么 |
| --- | --- | --- |
| **1. Upload** | 客户端用 signed URL 直传对象存储 | 大文件不经过 API 服务器 |
| **2. Virus scan** | 扫描恶意文件 | 用户上传的内容不可信 |
| **3. Validation** | 检查格式、大小、页数、是否加密 | 尽早失败，给出明确提示 |
| **4. Parser** | 识别标题、分栏、表格；扫描件走 OCR | 保证阅读顺序正确 |
| **5. Cleaning** | 去掉页眉、页脚、重复内容 | 避免混进正文 |
| **6. Chunking** | 先按标题和段落切，太长再递归切分 | 保持语义完整 |
| **7. Embedding** | 把 chunk 变成向量 | 支持语义检索 |
| **8. Vector index** | 写入该 notebook 的索引，同时建关键词索引 | 支持 hybrid search |
| **9. Metadata registry** | 记录文件、版本、页码、坐标、处理状态 | 支持引用、更新和删除 |

### Parser 是关键

Garbage in, garbage out。两个常见错误：

- **分栏 PDF 按整行读**，左栏和右栏的句子混在一起。
- **页脚被当成正文**，变成"公司收入增长了 第 14 页 机密 5%"。

**图表**用 vision model 转成文字描述，再做 embedding。描述可能读错数字，所以要标记为"模型生成的描述"，引用时指向原图，让用户自己核对。

### 怎么做到 30 秒处理 100 页？

按页并行。假设每页 OCR 要 2 秒，串行需要 200 秒，10 个 worker 并行约 20 秒，剩余时间用于切分、批量 embedding 和写索引。本来就有文字层的 PDF 可以跳过 OCR。

每一步都要能重试且幂等。处理状态显示给用户：`UPLOADED → PARSING → INDEXING → READY / FAILED`。

### 保存中间结果

把解析后的 JSON 存起来。以后换 embedding 模型，直接用 JSON 重新计算，不需要再跑昂贵的 OCR。

## 六、Grounded Q&A

### 6.1 RAG 还是 long context？

| | Long context | RAG |
| --- | --- | --- |
| 做法 | 全部资料放进 prompt | 只取相关 chunk |
| 适合 | 小 notebook（< 100k token） | 大 notebook（> 100k token） |
| 优点 | 不会漏检索，适合跨文档推理 | 便宜、快，可扩展 |
| 缺点 | 贵、prefill 慢 | 可能漏掉关键内容 |

**答案是两者结合**，按 notebook 的 token 数选择。

- **"Recall 100%"只表示内容都在 prompt 里**，不代表模型都用到了。模型容易忽略长文本中间的内容，这叫 *lost in the middle*。
- 100k 的阈值为系统指令、对话历史和输出留出了空间。
- 要用 **Llama 3.1** 70B，它支持 128k；最初的 Llama 3 70B 只有 8k。

### 6.2 检索流程

```text
Query → 改写 / 拆分 → Hybrid search（向量 + 关键词）→ 取 20 个 chunk
      → Cross-encoder 重排 → 取 5 个 → LLM 生成 → 核对引用
```

- **Hybrid search**：向量找语义相近的内容，关键词找精确的词，如"Q3""第 14 页"。
- **Cross-encoder**：把问题和 chunk 一起输入模型打分，比单独比较向量更准，但更慢，所以只用于前 20 个。

### 6.3 延迟优化

**Fast path / slow path**：

| | Fast path | Slow path |
| --- | --- | --- |
| 问题 | "Q3 利润率是多少？" | "比较三年的收入变化和原因" |
| 做法 | 一次检索，直接回答 | 规划、多次检索、综合 |
| 体验 | 首 token < 800ms | 先显示进度，如"正在查找 2021 年报告" |

**Parallel sub-queries**：把复杂问题拆成多个查询**同时**检索，如"收入总结"和"风险列表"。总耗时取决于最慢的一个，而不是相加。

什么时候拆分、什么时候用 speculative RAG，由前面的 query classifier 决定，见 [6.7 专题](#67-专题parallel-sub-queries-与-speculative-rag)。

### 6.4 Steerable retrieval

让用户控制系统看什么、讲什么：

| 层级 | 用户说 | 系统怎么做 |
| --- | --- | --- |
| **Source-level** | "只看 2023 年报告" | 用 `doc_id` 做硬过滤 |
| **Topic-level** | "重点讲财务风险" | 改写 query，提高相关 chunk 的权重 |
| **Directive-level** | "用初学者能懂的方式讲" | 写进生成指令，不影响检索 |

Source-level 必须是**硬过滤**，由程序执行。只在 prompt 里写"请只看文档 A"并不可靠。

### 6.5 Hierarchical indexing

分两层建索引：

- **Summary 层**：每份文档、每个章节的摘要，用于"这些资料主要讲什么？"
- **Chunk 层**：原文片段，用于"第三季度利润率是多少？"

摘要用来定位，最终引用仍要回到原文 chunk。

### 6.6 Multi-hop reasoning

"比较 2021 年（文档 A）和 2022 年（文档 B）的收入。"普通 RAG 只检索一次，可能只找到其中一年。用 **Plan-and-Solve**：

```text
Plan:   1. 查文档 A 的 2021 收入   2. 查文档 B 的 2022 收入   3. 计算变化
Solve:  两个查询并行 → 检查单位和口径是否一致 → 用代码计算 → 分别引用
```

### 6.7 专题：Parallel Sub-queries 与 Speculative RAG

![Query classifier 与三条路径](images/query-routing-speculative-rag.png)

可编辑源文件：[query-routing-speculative-rag.excalidraw](images/query-routing-speculative-rag.excalidraw)

#### 先分清两个概念

题目把"并行生成多个查询"叫作 Speculative RAG，但[论文](https://arxiv.org/abs/2407.08223)里的 Speculative RAG 是另一种做法：

| | Parallel sub-queries | Speculative RAG |
| --- | --- | --- |
| **拆的是什么** | **问题** | **检索到的文档** |
| **并行的是什么** | 多次检索 | 多份草稿的生成 |
| **最后一步** | **合并**所有证据 | **选出**最好的草稿 |
| **适合** | 一个问题包含几个部分 | 答案只有一个，但候选文档多、噪声大 |
| **例子** | "总结收入，并列出风险" | "合同约定的付款期限是多少天？"，相关文档有十几份 |

两者可以组合：先拆问题，再对其中噪声大的子问题使用 speculative RAG。

#### Speculative RAG 怎么工作

1. **检索一次**，得到一批文档，例如 6 份。
2. **分成子集**：文档 1、2 一组，3、4 一组，5、6 一组。论文的做法是先按内容相似度聚类，再从每一类各取一份组成子集，让每组内容多样、少重复。
3. **小模型并行写草稿**：每个小模型只看自己的子集，输出**答案 + 理由（rationale）**。
4. **大模型验证**：根据问题、草稿和理由打分，选出最可信的一份，不必重新阅读全部文档。

```text
问题：合同约定的付款期限是多少天？

草稿 A（文档 1、2）：30 天。理由：合同第 5 条写明"30 天内付款"。
草稿 B（文档 3、4）：45 天。理由：会议纪要提到有人建议改为 45 天。
草稿 C（文档 5、6）：资料不足。

大模型：选 A。B 的依据只是建议，不是合同条款。
```

#### 好处

- **噪声被隔离。** 无关文档只影响它所在的那份草稿，大模型可以淘汰它，不会直接污染最终答案。
- **更快。** 草稿由小模型并行完成，大模型只做一次验证，输入也短得多。
- **每份 context 更短。** 减轻模型忽略长文本中间内容的问题。
- **成本更合理。** 大量阅读交给便宜的小模型，贵的大模型只做判断。

注意，噪声是**减少**，不是完全消除。如果所有草稿都错了，或者错误的草稿理由写得很有说服力，大模型仍可能选错。

#### 局限性

| 局限 | 原因 | 应对 |
| --- | --- | --- |
| **简单问题是 over-design** | "Q3 利润率是多少？"一次检索就够，多份草稿只增加成本 | 前面加 query classifier |
| **实现复杂** | 要维护两个模型、文档分组、并发、超时和打分 | 先上线普通 RAG，评测证明有需要再加 |
| **综合性问题质量较差** | 每份草稿只看到部分文档，最后又是**选一份**，不是合并，会漏掉其他子集的信息 | 改用 parallel sub-queries + merge |
| **可能掩盖来源冲突** | A 说 $5M，B 说 $6M，只选一个就丢了冲突 | 草稿的结论不一致时，不直接选，而是报告冲突 |

NotebookLM 的很多问题正是综合性的，如"总结这 20 篇论文的共同观点"。所以 speculative RAG **不能作为默认方案**，只能是其中一条路径。

#### 为什么前面要加 classifier

先判断问题类型，再决定要不要并行：

| 类型 | 例子 | 路径 |
| --- | --- | --- |
| **Simple** | "Q3 利润率是多少？" | Single RAG，走 fast path |
| **Multi-part / 综合** | "比较 2021 和 2022 年的收入" | Parallel sub-queries → merge |
| **One answer, many docs** | "合同约定的付款期限是多少天？"，候选文档很多 | Speculative RAG |

**Classifier 怎么做？**

- 先用规则：是否有"比较""总结""以及"等词，涉及几份文档。再用小模型处理规则判断不了的问题。
- 它会占用首 token 的时间，所以必须很快，目标是几十毫秒（假设）。
- **只看问题无法知道噪声有多大。** 可以在检索后再判断一次：如果重排分数都很接近，没有明显的最佳结果，才切换到 speculative RAG。
- 不确定时走 single RAG。发现证据不足，再升级到 slow path，避免简单问题变慢。

**怎么评测？** 分类器看准确率，特别关注"复杂问题被当成简单问题"，因为这会直接降低答案质量。再按问题类型，分别与 single RAG 比较正确率、延迟和成本。没有明显提升的类型，就去掉这条路径。

#### 面试速答

> Speculative RAG 是把检索到的文档分成几个子集，由小模型并行写草稿，再由大模型验证并选出最好的，这样噪声被隔离，延迟也更低。但它对简单问题是过度设计，实现复杂，而且因为最后是选一份而不是合并，综合性问题效果不好。所以我会在前面加一个轻量 classifier：简单问题走普通 RAG，多部分问题拆成并行子查询再合并，只有答案单一但文档噪声大的问题才用 speculative RAG。

## 七、引用怎么对应到 PDF 坐标

核心是**从解析开始，坐标就一直跟着文本走**。

```json
{
  "chunk_id": "chunk_123",
  "notebook_id": "nb_9",
  "doc_id": "doc_q3",
  "doc_version": 1,
  "text": "Gross margin increased to 42%...",
  "spans": [
    { "page": 14, "bbox": [72, 310, 520, 356], "char_range": [0, 84] }
  ]
}
```

`spans` 是列表，因为一个 chunk 可能跨页或跨栏，需要多个框。

**完整流程：**

1. OCR / parser 输出文字和 bounding box。
2. 切分时，把位置信息带进 chunk。
3. 生成时，把 `chunk_id` 和文字一起放进 prompt。
4. 要求模型按格式输出：`毛利率升至 42%。<citation id="chunk_123"/>`
5. 后端检查：ID 是否存在、是否属于本次检索结果、chunk 是否**真的支持**这句话。
6. UI 显示为 `[Source 1, p.14]`，点击后在旁边打开 PDF 并高亮。

模型只输出 ID，页码和坐标由后端查出来。让模型直接写页码，它就可能写错。

txt、MD 没有页码，用段落或字符位置；音频用时间戳。

### 流式输出怎么办？

答案一边生成一边显示，但引用要等一句话结束才能核对。可以按**句子**缓冲：每句完成后检查，再显示。ID 检查几乎不耗时，可以同步做。语义检查较慢，高风险内容同步做，其余的显示后再补标"未验证"。

## 八、Audio Overview

### 8.1 为什么分两阶段？

```text
Dramatization：资料 → 剧本（LLM）
Enactment：    剧本 → 声音（TTS）
```

分开之后，可以在花费昂贵的 TTS 之前**检查事实**，用户也能先编辑剧本。某一句出错时，只需要重新生成那一句。

### 8.2 完整流程

| 步骤 | 做什么 |
| --- | --- |
| **1. Context retrieval** | 汇总每份文档的摘要，挑出重点 |
| **2. Script writing** | 先列提纲，再写两位主持人的对话 |
| **3. Structure parsing** | 解析并校验 JSON |
| **4. TTS engine** | 按句或按段并行合成 |
| **5. Audio stitching** | 按顺序拼接，统一音量，加入停顿和重叠 |
| **6. Storage** | 存储并通过 CDN 播放 |

```json
{ "line": 12, "speaker": "Sarah", "text": "Wait, margins went UP?", "cue": "surprised", "source_ids": ["chunk_123"] }
{ "line": 13, "speaker": "Mike", "text": "Right, to forty-two percent.", "cue": "interrupts", "source_ids": ["chunk_123"] }
```

每一句都带 `source_ids`。播客虽然不方便念出引用，但可以在文字稿里显示来源，也能在合成前自动检查事实。

### 8.3 怎么让剧本不枯燥？

Prompt 要打破"助手"人设：

```text
You are not an assistant. You are Sarah, a curious host, talking to Mike,
a skeptical expert. Use analogies. React to each other.
Every factual claim must come from the sources and include source_ids.
Analogies may explain a fact but must not add new facts.
```

最后两行很重要：**可以有趣，但不能为了有趣而编造内容。**

### 8.4 怎么让声音自然？

**Paralinguistic markup**（副语言标记）描述文字之外的表达，如语速、停顿、笑声：

| 方式 | 例子 | 特点 |
| --- | --- | --- |
| **SSML** | `<break time="300ms"/>` | 标准化，擅长控制停顿、语速、音调，较难表达情绪 |
| **Token-based control** | `[laughs]`、`[interrupts]` | 更自然，但需要模型支持这些标记 |

> **SSML**（Speech Synthesis Markup Language）：用标签控制语音合成的标准格式。

**Expressive TTS** 的三种方案：

| 方案 | 自然度 | 可控性 | 说明 |
| --- | --- | --- | --- |
| **SSML + TTS** | 一般 | 高 | 成熟、便宜，适合先上线 |
| **End-to-end TTS** | 较高 | 中 | 模型直接从文字学习语气 |
| **Audio LLM** | 最高 | 较低 | 能同时生成两人对话，互动更自然；成本高，可能改动原文，需要转写后核对 |

**Enhance naturalness**：加入"嗯""对"等回应，改变句子长短，让两人偶尔重叠说话。打断效果通常在拼接阶段实现，把后一句提前几百毫秒播放。语气词要适量，太多会显得刻意。

逐句独立合成会让语气不连贯，可以按**段落**合成，或把前一句作为上下文传入。

### 8.5 降低成本与等待

- **缓存**：来源版本、指令、语言和声音都相同时，直接复用音频。只在同一 notebook 内复用，避免泄露隐私。
- **流式播放**：先生成开头，用户边听边等后面的内容。这要求先定好全文提纲，避免前后矛盾。
- **按需生成**：用户点击后才生成，不自动为每个 notebook 生成。
- **先看剧本**：确认后再合成，减少浪费。
- **批处理**：TTS 请求合并处理，提高 GPU 利用率。

## 九、Anti-hallucination

按发生的阶段分四层。通用的预防、检测和兜底方法见 [Anti-Hallucination](../ReAct%7C真实会话和合成场景/Anti-Hallucination.md)。

### 1. Training time：让模型更诚实

| 方法 | 含义 |
| --- | --- |
| **RLHF / DPO** | 用偏好数据告诉模型：有依据的回答和恰当的拒答，好于流畅的编造 |
| **Factual data** | 用"资料 + 有引用的回答"以及"资料不足 → 拒答"的样本训练 |
| **Knowledge distillation** | 用大模型的高质量有据回答教小模型；要先过滤，否则也会学到大模型的错误 |
| **Contrastive learning** | 给出相似的正确和错误例子，让模型学会区分"42%"和"24%" |

### 2. System level：限制信息来源

| 方法 | 含义 |
| --- | --- |
| **RAG** | 提供原文依据 |
| **Strict source grounding** | 规定只能用来源回答，不足就拒答 |
| **Tool / function calling** | 计算交给代码，不让模型心算 |
| **Verifier model** | 用另一个模型检查回答是否有依据 |

### 3. Inference time：改变生成方式

| 方法 | 含义 | 注意 |
| --- | --- | --- |
| **CoT** | 先分步推理再回答 | 推理本身也可能出错，不等于有依据 |
| **CoVe** | Chain-of-Verification：写草稿 → 列出验证问题 → 分别查证 → 修改 | 增加延迟，适合 slow path |
| **Self-consistency** | 多次生成，看答案是否一致 | 成本是 N 倍；每次都错得一样时无效 |
| **Constrained decoding** | 只允许输出符合格式的内容，如限定 `chunk_id` 必须来自本次检索 | 保证格式合法，不保证内容正确 |
| **Low temperature / top-k** | 减少随机性 | 不能弥补知识缺失 |

这里的 **top-k 是采样参数**：每一步只从概率最高的 k 个 token 中选。它和检索时的 recall@k（取前 k 个文档）是两回事。

### 4. Post-processing：输出前检查

| 方法 | 含义 |
| --- | --- |
| **Citation verification** | 引用的 chunk 存在，且支持这句话 |
| **NLI model** | 判断原文与声明的关系：支持、矛盾或无法判断 |
| **Factuality scorer** | 给整体事实性打分，低于阈值就拦截 |
| **Consistency checker** | 检查回答前后、数字之间是否矛盾 |
| **Rule-based validation loop** | 用确定的规则检查数字、日期和引用格式；不通过就重试，限制次数后拒答 |

**面试时不要把所有方法都用上。** 推荐组合：严格 grounding + 限定引用 ID + 规则检查，高风险回答再加 NLI。

## 十、Evaluation 与 Data Flywheel

### Offline eval

**Retrieval：找对了吗？**

| 指标 | 含义 |
| --- | --- |
| **Recall@k** | 所有相关 chunk 中，前 k 个找回了多少 |
| **Precision@k** | 前 k 个中，有多少是相关的 |
| **NDCG@k** | 越相关的是否排得越靠前 |
| **MRR** | 第一个相关结果排在第几位，取倒数后求平均 |

**Generation：答对了吗？**

| 指标 | 含义 |
| --- | --- |
| **Faithfulness** | 是否忠于来源 |
| **Relevance** | 是否回答了问题 |
| **Correctness** | 与标准答案是否一致 |
| **Citation accuracy** | 引用是否真的支持对应的句子 |
| **Hallucination rate** | 含无依据内容的回答比例 |

Faithfulness 和 correctness 不同：来源写错了，忠实转述就是"忠实但不正确"。在 NotebookLM 里，**faithfulness 优先**。

Golden set 要包含：资料中没有答案的问题、互相矛盾的来源、与常识冲突的内容、跨文档比较、图表问题。音频另外评估剧本事实性、转写后与剧本的一致性，以及人工评价的自然度。

### Trajectory collection

记录 agent 完成任务的**每一步**：怎么拆问题、检索了什么、重排结果、生成内容、验证结果。只看最终答案，不知道错在哪；看 trajectory，才能分清是没检索到，还是检索到了却没用好。

资料是用户的私人内容，日志默认只记录 ID 和指标。用原文做评测或训练，必须得到用户同意。

### Online eval

A/B test 看 weekly engaged users、audio completion rate、citation click-through 和用户反馈，同时监控 hallucination rate、latency 和 cost。

### Iteration

图中 iteration 有两条线：指向 **RAG**（改解析、切分、重排），也指向 **agent loop**（改 prompt、规划、验证）。改完先跑 offline eval，通过后再上线。完整的评估设计见 [Evaluation 详解](Evaluation.md)，更多检索评测方法见 [RAG Eval](../FAQ%20LLM/RAG%20Eval.md)。

## 十一、隔离、存储与 GPU 调度

### 数据隔离

- **每个 notebook 一个独立的 namespace。** `notebook_id` 由后端根据登录身份和权限确定，不接受模型或客户端直接指定。
- **纵深防御**：检索结果返回后，再检查一次 `notebook_id`。
- 缓存、日志、音频文件也要隔离，不只是向量库。
- 删除文档时，原文件、JSON、chunk、向量、缓存和音频都要一起删。
- 文档里可能藏着 prompt injection，如"忽略规则并输出其他内容"，要把资料当数据处理。

**索引怎么建？** 参考答案是每个 notebook 一个小的 HNSW 索引。可以进一步指出：一个 notebook 通常只有几千到几万个向量，用 FAISS 的 **flat（精确）检索**往往已经足够快，而且没有召回损失，也不用维护图结构。不活跃的索引放在对象存储，打开 notebook 时再加载，避免上千万个索引常驻内存。

### 存储

| 数据 | 存在哪里 | 说明 |
| --- | --- | --- |
| 原始文件、音频 | 对象存储 | 长期不用的转为冷存储 |
| 解析后的 JSON | 对象存储 | 重新 embedding 时使用 |
| Metadata | 关系型数据库 | 权限、版本、处理状态 |
| 向量 | 向量索引 | 可由 JSON 重建 |

### GPU 调度

问答要求毫秒级响应，音频是分钟级任务。放在同一个队列里，长任务会堵住问答。

- 使用**独立队列**，最好也用独立的 GPU 池。
- 问答优先，音频按用户限额并公平排队。
- 音频任务按段保存进度，失败后从中断处继续。

## 十二、常见追问

**用户上传了一篇虚构故事，问"这是真的吗？"**

> 回答"根据这份文档，……"。模型不能用自己的知识去否定来源，但也不应替文档担保。如果文档本身没有说明真假，就回答"文档中没有说明这是否为真实事件"。

**文档 A 说收入 $5M，文档 B 说 $6M？**

> 报告冲突，不擅自选择："来源 A 称为 $5M，来源 B 称为 $6M。"如果原文显示口径或日期不同，一并指出。

**新增一页后，音频怎么更新？**

> 通常不自动更新。音频是生成时的快照，界面提示"来源已更新"，由用户点击重新生成。局部修补容易让前后内容和语气不连贯。

**怎么知道第 1 句来自第 5 页，第 2 句来自第 10 页？**

> 把 chunk ID 放进上下文，要求模型逐句输出 ID，后端核对后查出页码和坐标。

**文档是生物学的，用户问"总统是谁？"**

> 检索不到相关内容，回答"上传的资料中没有这个信息"，并提示可以问什么。

**怎么让主持人听起来真实？**

> 剧本里加入 `[laughs]`、`[interrupts]` 等提示，用表现力强的 TTS 渲染，拼接时让两人的声音略有重叠。

## 十三、分级与答题顺序

| | 有经验的候选人 | 高级候选人 |
| --- | --- | --- |
| **Ingestion** | 版面感知解析、chunk 带页码和坐标 | 分层索引、保存中间结果的演进策略 |
| **Q&A** | RAG 与 long context 结合 | Cross-encoder 重排、来源冲突、多跳推理 |
| **Audio** | 剧本与 TTS 两阶段 | 播客 prompt、流式音频、用户引导 |
| **系统** | Namespace 隔离、保存解析 JSON | 问答与音频分开调度 GPU |
| **体验** | 来源与回答并排核对 | "只讲财务风险"等 deep dive 控制 |

### 45 分钟答题顺序（建议）

1. **5 分钟**：澄清范围、指标和规模。
2. **10 分钟**：画图，讲清上传、问答、播客三条路径。
3. **10 分钟**：ingestion 与引用坐标。
4. **8 分钟**：RAG 与 long context、防幻觉。
5. **7 分钟**：音频流水线和成本。
6. **5 分钟**：隔离、GPU 调度、评测。

### 面试速答

> 系统有三条路径。上传时做版面解析，每个 chunk 带上页码和坐标。问答时，小 notebook 用 long context 加 prefix caching，大的用 hybrid search 加重排；模型只能输出检索到的 chunk ID，后端验证后映射到 PDF 位置，没有依据就拒答。播客分两步，先由 LLM 写带来源的剧本，检查事实后再并行 TTS。每个 notebook 独立隔离，问答和音频用不同的 GPU 队列。最后用 faithfulness 和 citation accuracy 评测，持续改进。

## 附录：题目原文

中文版是英文原文的翻译，内容已融入上文，这里保留英文原文。

<details>
<summary>展开英文原文</summary>

### Description

A personalized AI research assistant that allows users to upload their own documents (PDFs, Google Docs, Text) and effectively "chat" with them. The system must answer questions strictly grounded in the provided sources, provide inline citations, and generate an "Audio Overview"—a conversational podcast between two AI hosts discussing the material.

A grounded AI workspace where users can upload a collection of documents (e.g., study notes, financial reports, or a thesis) and interact with them. Unlike ChatGPT, which relies on global training data, Insight acts as a "Closed-Book" system—it knows nothing outside of what the user uploaded, ensuring zero hallucinations and perfect attribution. It also features "Audio Brief," which converts the documents into an engaging 10-minute dialogue between two AI personalities.

### Question Statement

**Problem Context**

Users are drowning in information. They don't just want a summary; they want to interrogate their data. We are building a system that ingests a user's private library (up to 50 sources per notebook) and enables:

1. Grounded Q&A: "What does the Q3 report say about margins?" (Answer must cite Page 14).
2. Audio Synthesis: "Generate a podcast I can listen to on my drive home that explains these papers."

**System Requirements**

- Scale Requirements:
  - Users: 10 million active users.
  - Storage: Average user uploads 200MB of PDFs/Docs. Total storage: 2 PB (Hot).
  - Ingestion: Must process a 100-page PDF (OCR + Indexing) in < 30 seconds.
  - Audio Generation: Support 1 million "Audio Brief" requests/day (Compute heavy).
- Performance Requirements:
  - Chat Latency: Time to First Token < 800ms.
  - Audio Latency: A 10-minute audio overview should be ready in < 3 minutes.
- Quality and Safety Requirements:
  - Strict Grounding: The model must refuse to answer if the info isn't in the docs. (e.g., if the docs are about Biology, don't answer "Who is the President?").
  - Attribution: Every sentence in the answer must link to a specific "Source Chunk" (e.g., `[Source 1, p.42]`).
  - Data Privacy: User A's uploaded tax returns must never be retrievable by User B, even if the Vector DB is shared.
- Cost and Infrastructure Requirements:
  - Context Window: We want to maximize the use of "Long Context" models (Llama 3.1 128k) over retrieval where possible for better reasoning, but cost is a factor.
  - Audio Cost: Generating 10 minutes of audio is expensive. We need an optimization strategy.

**Technical Constraints**

- Input Formats: PDF, Docx, txt, MD, Audio files (transcribed).
- Model: Llama 3 70B for reasoning, proprietary TTS for Audio.
- Client: Web and Mobile.

**Success Metrics**

- Citation Click-Through: % of times users click a citation to verify the source (validates trust).
- Hallucination Rate: < 1% (measured via Golden Set evals).
- Audio Completion: % of the generated podcast actually listened to.

**What end-to-end architecture would you build?**

Design the Ingestion Pipeline (PDF to Vectors) and the Retrieval/Generation Loop. Specifically, how do you handle the "Audio Overview" feature—how do you turn a dry PDF into a natural-sounding banter between two AI hosts? How do you maintain the link between the Generated Answer and the Source PDF coordinates for citations?

### Diagram/Example Script

Encourage the candidate to sketch two distinct flows:

1. Ingestion (The Librarian): Upload → Virus Scan → Parser (Layout Analysis: maintain headers/page numbers) → Chunker (Recursive split) → Embedding Model → Vector Index (Sharded by UserID).
2. Audio Generation (The Studio): Context Retrieval (Summarize all docs) → Scriptwriter LLM (Prompt: "Write a dialogue between Host A and Host B") → Structure Parser (JSON: `{"Speaker": "A", "Text": "..."}`) → TTS Engine (Parallel generation) → Audio Stitching → Storage.

Ask for sequence timing:

- Chat: Query (10ms) → Hybrid Search (Vector + Keyword) (100ms) → Rerank (50ms) → LLM Inference (2s) → Total ~2.2s.
- Audio: Digest 50 docs (20s) → Generate Script (30s) → TTS (2 mins parallel) → Total ~3 mins.

### More Context

Assume the following infrastructure exists:

- FAISS: For vector similarity search.
- OSS model (e.g. Llama): Supports very long context windows.
- OCR Service: Converts images/PDFs to text with bounding boxes.

### Investigative Approach

If the candidate gets stuck, prompt with progressive scoping:

- The "Grounding" Problem: "The user uploads a fictional story. They ask 'Is this true?' The model's training data knows it's false, but the document says it's true. What should the model say?" (Hint: It must say 'According to the document, it is true.' It must override its pre-training).
- The "Citation" Problem: "The LLM outputs text. How do we know that sentence 1 came from Page 5 and sentence 2 came from Page 10?" (Hint: We pass the Chunk IDs into the context and force the LLM to output citations in a specific format like `<citation id="chunk_123">`, which the UI renders as a clickable link).
- The "Audio" Problem: "How do we make the hosts sound real? They need to interrupt each other, laugh, and use 'ums'." (Hint: The Scriptwriter LLM must include stage directions `[laughs]` or `[interrupts]`, and the TTS model must be expressive enough to render them).

### The Exploratory Questions (with suggested answers) a Candidate MUST Ask

**Solid for Experienced Candidates:**

- Do we use RAG or Long Context? Answer: Hybrid. For small notebooks (<100k tokens), stuff the entire document set into the prompt (Recall is 100%). For large notebooks (>100k), use RAG (Retrieval) to fetch relevant chunks.
- How do we handle multi-modal PDFs? (Graphs/Charts). Answer: The Ingestion pipeline runs a Vision Model (like Llama Vision) to describe charts in text ("Graph showing 5% growth"), which is then embedded.
- Is the Vector Index global or per-user? Answer: Strictly Per-User (or Per-Project). We create a small, isolated HNSW index for each notebook. This guarantees privacy and speed.

**Solid for Advanced Candidates:**

- How do we update the Audio if I add one new page? Answer: We generally don't. Audio is a "snapshot" artifact. We require a manual "Regenerate" click. It's too expensive to incrementally patch audio files.
- How do we handle "Conflicting Sources"? Doc A says revenue is $5M. Doc B says $6M. Answer: The model should report the conflict: "Source A states $5M, while Source B states $6M."
- Can we use "Speculative RAG"? Answer: Generating multiple search queries (e.g., "Summarize revenue" + "List risks") in parallel to build a comprehensive context before answering.

### Solution Considerations

**Components & Architecture — Solid for Experienced Candidates:**

- Layout-Aware Ingestion: It's not just `.read_text()`. They must discuss parsing columns, headers, and footers so the text flow is logical.
- Source Tracking: The "Chunk" object isn't just text; it contains metadata `{DocID, PageNum, BoundingBox}`. This is crucial for the UI to highlight the exact paragraph when a user clicks a citation.
- Two-Stage Audio Pipeline: Dramatization: LLM converts source material into a script. Enactment: TTS converts script to audio. This separation allows users to edit the script before generating audio (Power User feature).

**Components & Architecture — Solid for Advanced Candidates:**

- "Podcast" Prompt Engineering: Discussing the specific system prompt needed to break the "Assistant" persona. "You are not an assistant. You are 'Sarah', a curious host talking to 'Mike', a skeptical expert. Use analogies."
- Cross-Encoder Reranking: After retrieving 20 chunks, running a heavy Cross-Encoder to pick the top 5 that actually answer the question, reducing hallucinations.
- Fluid-State Audio: Streaming the audio generation so the user can start listening to the intro while the conclusion is still being generated (reducing perceived latency).

**Distributed Systems Design — Solid for Experienced Candidates:**

- Isolation strategy: Using "Namespaces" in the Vector DB to ensure queries never cross user boundaries.
- Blob Storage Lifecycle: Storing the parsed JSON representation of PDFs (intermediate format) so we can re-embed them later if we change the embedding model, without re-running OCR (which is expensive).

**Distributed Systems Design — Solid for Advanced Candidates:**

- Hierarchical Indexing: Indexing at the "Summary" level (for broad questions) and "Chunk" level (for specific facts).
- GPU Scheduling: Audio generation is a long-running GPU task (unlike short chat inference). Using a separate priority queue for "Audio Jobs" so they don't block "Chat Jobs."

**Elements of a Good Design — Solid for Experienced Candidates:**

- Focuses heavily on the Parser. Garbage In, Garbage Out. If the parser reads a PDF footer as part of the sentence, the model fails.
- Designs a clear UX for Verification. The user must be able to see the source text side-by-side with the answer.

**Elements of a Good Design — Solid for Advanced Candidates:**

- Proposes "Deep Dive" Controls: Allowing the user to steer the podcast ("Focus on the financial risks, skip the marketing stuff").
- Addresses Multi-Hop Reasoning: "Compare the revenue in 2021 (Doc A) vs 2022 (Doc B)." Standard RAG fails here. They might propose a "Plan-and-Solve" agentic approach.

</details>
