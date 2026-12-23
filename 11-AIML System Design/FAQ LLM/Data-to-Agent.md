# Data-to-Agent 详解

[返回 FAQ LLM 案例总览](Design%20a%20FAQ%20LLM.md)

> 以下为中文补充笔记。模型规格、价格和延迟沿用原笔记的估算与引用口径，部署前需按实际模型、硬件和负载重新验证。

## 一、如何实现实时数据搜索？
核心思路　分层架构（Tiered Data Access）。

### 常见的三层数据访问架构
**Tier 1 · 结构化查询　·　延迟 <0.1s-1s**

用途　实体精确查找（订单号、状态、用户信息）　·　覆盖大部分简单查询
数据源　GraphQL / REST API + 业务数据库（MySQL / Postgres）+ 缓存（Redis）

**Tier 2 · 实时工具　·　延迟 0.5s-5s**

用途　活数据验证（最新状态、近期变更）　·　覆盖实时上下文
数据源　MCP Server / CLI / 第三方 API

**Tier 3 · 深度分析　·　延迟 1s-10s+**

用途　历史趋势、跨数据源关联分析　·　覆盖复杂问题
数据源　Trino / ClickHouse / 数仓（BigQuery / Snowflake）+ RAG

### 实现模式
用户提问 → Agent 判断　需要实时数据？还是静态知识？

静态知识 → RAG（预索引的文档向量库）

实时数据 → Tool Call（API/DB 实时查询）

混合型 → RAG + Tool 组合

### Push vs Pull 模型
数据平台通常设计成双通道。

Pull（拉取）　用户主动提问时，Agent 按需查询数据。

Push（推送）　数据变更主动通知 Agent，适用于实时告警、状态监控。

### 关键基础设施
3P 数据（物流、支付等第三方系统）　Webhook → 消息队列（Kafka / SQS） → 本地缓存镜像（Redis / DB）。

1P 数据（订单、工单等自有业务数据）　状态变更事件 → Event Bus（Kafka / Pulsar）。

Agent 订阅机制　per-user per-agent 的队列或 topic，通过 SSE / WebSocket 推送给 Agent。

## 二、如何实现 Data-to-Agent？
"Data to Agent" 的核心是给 Agent 提供获取数据的 Tools。

### 三种 Data-to-Agent 模式
**Context Injection　·　适用于小规模静态知识**

预处理后直接放入 prompt。
优点　简单、可控　·　缺点　占 token，不够新

**Tool-based Retrieval　·　适用于动态数据**

Agent 调用搜索/查询工具。
优点　灵活、实时　·　缺点　依赖 Agent 决策质量

**Event-driven Push　·　适用于监控/告警**

数据变更主动推送给 Agent。
优点　最实时　·　缺点　架构复杂

### 推荐组合
**Layer 1 · Context（固定注入）**

System prompt + Schema 定义
核心 FAQ 文档（几十条，直接放 context）

**Layer 2 · RAG Tool（按需召回）**

大规模文档库向量检索
Top-K chunk 进入 context

**Layer 3 · Live Tool（实时查询）**

API 调用获取最新状态
数据库查询获取具体数值

## 三、一定要 RAG 吗？

### RAG vs 全文 Context vs Fine-tuning（页数仅作粗略参考）
**RAG　·　适用条件　知识库 >50 页**

优点　可扩展、可更新、可引用　·　缺点　依赖检索质量

**全文 Context　·　适用条件　知识库 <50 页**

优点　简单、无信息丢失　·　缺点　Token 贵，LLM 可能迷失

**Fine-tuning　·　适用条件　风格/格式要求**

优点　内化知识、低延迟　·　缺点　更新慢、成本高

**RAG + Long Context　·　适用条件　文档中等**

优点　检索缩小范围后全文加载　·　缺点　稍复杂

### RAG 的取舍
当原始文档很长时，使用 RAG + chunk 更好。

效率　只喂相关 chunk，LLM 不用处理全部。

精度　LLM 面对长 context 容易遗漏。

但 RAG 的 trade-off 是严重依赖检索质量，如果最相关的内容没被检索到，效果反而不如全文。

### 决策树
你的知识库有多少 token？多久更新一次？QPS 多高？

- &lt; ~200K tokens + 稳定 → 全文放 context + prompt cache（CAG，不需要 RAG）

- &lt; ~200K tokens 但频繁更新 / 高 QPS → Hybrid RAG（cache 频繁失效，全量 token 太贵）

- &gt; ~200K tokens → Hybrid RAG（BM25 + 向量, RRF）+ Reranker + Contextual Retrieval
- 需要全局总结时再加 Hierarchical Summarization

- 跨文档推理 / 精确 ID 查找 / 首轮检索失败 → 升级到 Agentic Search（多轮 grep/关键词 + 语义检索）

### 为什么不再按页数划分（2026-11 更新）
窗口已经不是瓶颈　主流模型普遍支持 1M 级 context（Gemini、Claude、Kimi K3.1、DeepSeek V4.1）。1 页约 500-800 tokens，200K 约 300 页。

真正的限制是有效上下文　单 needle 检索 >99%，但语义改写 / multi-needle 随长度明显下降（context rot）；RULER 估计有效窗口只有标称的 50-65%。

成本　200K tokens 全文每次查询约 $0.40，prompt cache 后约 $0.02，RAG 约 $0.01（Qdrant 按 Claude 价格估算）。cache 把差距从 ~40x 缩到 ~2x，所以小而稳定、查询频繁的知识库适合 CAG。

质量　全文 73.1% vs RAG 65.4%，但 token 成本 26x（2024 研究）；延迟两者差异不显著（arXiv 2606.20898）。

Contextual Retrieval（Anthropic）　top-20 检索失败率 5.7% → 2.9%（+ contextual BM25） → 1.9%（+ rerank）。

Agentic Search 只作为升级路径　纯关键词工具 + agent 可达传统 RAG 90%+ 效果（AWS, arXiv 2602.23368），但多轮调用延迟最高。

## 四、多模态数据怎么办？

### 处理策略（数据类型 → 处理方式 → 检索方式）
图片 → LLM 生成描述 → 文本 embedding → 文本相似度匹配描述

PDF 中的图表 → OCR + 表格解析 + caption 生成 → 文本检索

音频 → ASR 转文字 → 文本处理 → 文本检索

视频 → 关键帧提取 + 描述生成 + 字幕 → 文本检索

代码截图 → OCR → 代码文本 → 代码搜索

### 图片 RAG 方案
Image → LLM 生成 Caption/Description → Embedding（Qwen3-Embedding / BGE-M3） → Vector Store（Milvus / Qdrant / pgvector）

User Query → Query Embedding → Similarity Search → 找到相关描述 → 返回原始图片

### 关键注意
预生成描述（离线），不要实时生成（延迟太高）。

描述要详尽　包含图表数据、关键元素、上下文。

保留原始文件引用，答案中可以展示原图。

描述质量是核心瓶颈　差的描述 = 检索不到。

### 多模态 LLM 方案（规模、架构与单并发首个 token 延迟）
**Llama 3.2-11B Vision　·　11B dense　·　cross-attention adapter**

单并发 TTFT　Image: ~200ms (H100) / ~370ms (A100)，1120² 图，1K input

**Llama 4 Scout　·　109B / 17B active MoE　·　early fusion**

单并发 TTFT　Text: ~90-120ms (H100 TP4-8)；Image 无公开数据

**GLM-4.6V-Flash　·　9B　·　图像+视频，原生 tool calling**

无公开 TTFT

**Qwen3.5-35B-A3B / Qwen3-VL-8B　·　35B / 3B active；8B　·　early fusion / ViT**

无公开 TTFT

**Gemma 4 26B-A4B / 31B　·　25B / 3.8B active MoE；31B dense　·　原生图像输入**

无公开 TTFT

公开数据来源　NVIDIA NIM VLM benchmark（concurrency=1）。

注　前沿开源大模型（Kimi K3 2.8T、Muse Spark Open 816B/42B active、GLM-5.3、DeepSeek V4.1 Flash）没有列入上面的对比。

它们只有 API 端到端 TTFT（Artificial Analysis：DeepSeek V4.1 Flash ~1s，Muse Spark ~1.5s，GLM-5.3 / Kimi K3 ~3.4s）。这个数字含网络、排队和 reasoning 时间，而且是文本输入，和上述模型自部署的 ms 级数字不可比。

部署门槛高一个量级　例如 Muse Spark Open BF16 需要 ~2TB 显存，NVFP4 也要 ~700GB；Kimi K3 总参数 ~2.8T，4-bit 量化也要 ~1.4TB。

FAQ bot 里更合适的用法是离线　生成图片 caption，或者当 teacher 蒸馏小模型。在线实时推理还是用上面列出的小模型。

数据截至 2026-11，引用前需核对官方 model card。

## 五、预处理数据的好处和坏处

### 预处理（Offline）与实时处理（Online）
延迟　　离线　查询时极快（已建好索引）　·　实时　查询时需等待处理

成本　　离线　一次处理多次使用　·　实时　每次查询都要计算

质量　　离线　可人工审核、迭代优化　·　实时　无法保证每次质量

新鲜度　　离线　可能过时（取决于刷新频率）　·　实时　永远最新

灵活性　　离线　固定粒度（chunk 大小固定）　·　实时　可按需调整

存储　　离线　需要额外存储空间　·　实时　无额外存储

调试　　离线　可检查中间产物　·　实时　难以复现问题

### 具体场景分析与建议
Chunking（必须做）　控制粒度、保留语义边界，但可能切断上下文。

生成 Summary（长文档做）　压缩信息、加速检索，但可能丢失细节。

图片 → 文本描述（推荐）　支持纯文本检索，但描述可能不准确。

表格 → Markdown（推荐）　LLM 理解更好，但可能丢失格式含义。

去重/清洗（推荐）　减少噪音、提升质量，但可能误删有用信息。

翻译/标准化（按需）　统一语言/格式，但翻译可能引入错误。

### 个人经验总结
预处理的核心收益是把 compute 从 query-time 移到 index-time。

Index-time 可以容忍高延迟（分钟级），quality 可以更高。

Query-time 必须 <5s，所以越多工作提前做越好。
