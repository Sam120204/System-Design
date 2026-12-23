# Design a FAQ LLM

*Google, Robinhood, Meta*

## Interview Question

### Description

Designing a FAQ LLM, that elaborate on approaching the project from data collection to training the model, and eventually serving it. Nuances for training, data curation, deployment considerations.

### Question Statement

Assume you want to build a FAQ model for a company/PyTorch. How would you approach this project? Follow-up questions cover cost efficiencies, transfer learning, distributed training knowledge, and deployment considerations.

Sub-topics are up to the interviewers and mostly we aim to understand the candidate understanding of e2e of the stack and technical knowledge of each stage.

---

## Problem Settings

### Success metrics

**How to define metrics here?**

- Conversation success rate.
- User satisfaction (1-5 stars) [for RL approach].
- **Component-level metric.**
  - System-level monitoring.
  - **Data acquisition metric.**
    - **This is the important piece**: How to acquire data and ensure FAQ being generated has high-quality (accuracy, relevance, success rate).

### Scale

- Traffic volume: 100k / 1M questions per day.
- **Onboarding data.**
  - Where are the sources?
  - How many websites to process?
  - How to handle data being refresh from sources?

---

## Area to gather signals

### Data Acquisition

- **If data comes from website, what are the options to acquire data?**
  - Bring data in-house (need to explain pro / con).
  - Keep data offsite, then need to provide trade-off in being able to search these data online.
- **If data comes from CSV / PDF.**
  - How to ensure we can acquire these data and ensure LLM can process & understand these data.

### Data Representation

- If data stays in-house, how to incorporate with AI Agent.

---

## Building FAQ Agentic Agent

### Prompting only

- **Real-time data search.**
  - How to do it?
- **Pre-process data system.**
  - Pro / Con.
- **How to enable data to agent?**
  - How to build this RAG? How to handle different modalities?

### Training

This approach means you want to coach the AI Agent to adapt / learn new knowledge.

- How to curate training data?
- Which models, and why choosing such options?
- **Which training paradigm?**
  - Continue pre-training.
  - Post training / Fine-tuning / distillation.
  - What's the pro / con?

### Evaluation

- **How to break down component-level metrics?**
  - Data Acquisition.
  - RAG.
  - Response Quality.
- What's biz metrics to capture?
- How to do A/B testing?

### Deployment

- Depends on model of choice, how to serve this?

---

## 1. Requirements and scale

Assume a documentation assistant that answers questions about product features, policies, troubleshooting and technical APIs. It supports multi-turn conversations, cites the original sources and escalates uncertain questions to a human or the official support channel.

| Dimension | Initial assumption |
| --- | --- |
| Traffic | 100,000–1,000,000 questions/day, or 1.16–11.57 average requests/s |
| Peak traffic | 5× average, or approximately 6–58 requests/s |
| Knowledge base | 100,000 documents across 1,000 approved source sites or repositories |
| Retrieval input | Approximately 2,000 tokens per generation, including history and evidence |
| Generated output | Approximately 200 tokens per answer |
| Target quality | ≥90% conversation success on a representative labeled set |
| Target latency | p90 time to first token ≤2 s and p90 completion ≤10 s |
| Freshness | Critical sources updated in the index within 15 minutes, routine sources within 24 hours |

These are illustrative starting points. Validate them against real traffic, source inventory, support workflows and business priorities. At 58 peak requests/s, the generation tier must handle roughly 116,000 input tokens/s and 11,600 output tokens/s before accounting for caching, routing and request-length variation.

## 2. High-level architecture

![FAQ LLM architecture and evaluation metrics](images/faq-llm-architecture.png)

The diagram describes two connected workflows. The data pipeline builds searchable indexes from source documents. The online request path retrieves and ranks evidence, assembles context and generates a grounded response.

### Offline data path

1. Acquire internal and external documents, preserving their source URL, revision and access permissions.
2. Clean and normalize each document, then divide it into meaningful chunks.
3. Build a dense vector index for semantic similarity and a sparse index for keyword matching.
4. Publish versioned indexes and continuously process document additions, edits and deletions.

### Online request path

1. **Intent classification** routes the user query to documentation search, a structured-data tool, live search, clarification or escalation.
2. **Query rewriting** resolves references in multi-turn history and produces a standalone search query while preserving important identifiers, versions and error codes.
3. **Retrieval** searches dense and sparse indexes in parallel, restricted to the user's authorized sources and the relevant product or version.
4. **Reciprocal rank fusion (RRF)** combines both ranked lists into a candidate set.
5. **Reranking** scores candidate passages against the original question using a more accurate cross-encoder.
6. **Context assembly** selects diverse, authoritative passages within the prompt token budget and attaches citation metadata.
7. **LLM generation** produces the answer using the supplied evidence.
8. **Guardrails** enforce access control, detect unsupported claims and validate citations. The service returns the answer, asks a clarifying question or escalates when evidence is insufficient.
9. **Logging** records stage latency, document versions, retrieval results, response feedback and outcomes after applying privacy and retention controls. These traces support evaluation and future training.

## 3. Data acquisition

### Sources and ownership

| Source | Examples | Acquisition |
| --- | --- | --- |
| Official public documentation | PyTorch docs, release notes, API references | Sitemap, Git repository, crawler or webhook |
| External knowledge | Wiki and Stack Overflow | Approved APIs or live search with authority checks |
| Internal knowledge | Company docs, codebase, support posts and QA pairs | Authenticated connectors, exports and change events |
| Structured records | CSV exports, pricing or product tables | Schema-aware ETL or read-only database connector |
| Unstructured files | PDFs, manuals and scanned documents | Layout-aware extraction and OCR when needed |

Prefer maintained sources for policy and version-specific answers. Assign each source an owner, update frequency, authority level and access policy. Historical support tickets can reveal common questions, but answers need verification against current documentation.

### In-house snapshots versus live search

| Approach | Advantages | Trade-offs |
| --- | --- | --- |
| Snapshot and index in-house | Fast retrieval, controlled ranking, reproducible citations and access filtering | Storage, crawler maintenance, synchronization lag |
| Search original sources at request time | Latest information and fewer replicated documents | Network latency, external availability, rate limits and variable search quality |
| Hybrid | Fast indexed answers with live lookup for freshness-sensitive queries | Additional routing and source reconciliation |

For the FAQ assistant, start with snapshots of approved sources and use live tools for fast-changing information such as service incidents or newly released documentation.

### Website snapshot pipeline

- Discover URLs through sitemaps, repository trees and source catalogs. Use webhooks where available and scheduled crawling otherwise.
- Honor source access rules, use conditional HTTP requests and compare content hashes to avoid redundant downloads.
- Remove navigation, ads and repeated page boilerplate while retaining headings, code blocks, links and table structure.
- Convert the cleaned content into Markdown or another canonical representation. Retain the URL, anchor, title, version, timestamp and source permissions.
- Chunk, embed and index the content. Reindex changed chunks, invalidate removed chunks and publish dense and sparse index updates consistently.

Measure source coverage, crawl success, extraction quality, duplicate rate and the elapsed time from a source change to searchable content. Use sampled human review to catch silent extraction errors.

### Structured data (CSV and tables)

Preserve headers, data types, units and relationships. When a row can answer a question independently, generate a self-contained record such as “Product A — monthly fee — $10 — Canada.” This makes row-level retrieval meaningful even after chunking.

For aggregation, filtering or comparisons over many rows, load the structured data into a queryable store and expose a schema-aware natural-language-to-SQL tool. Validate generated SQL, restrict it to authorized read-only tables, cap result size and use the returned records as answer evidence.

### Unstructured data (PDF)

1. Detect page layout, headings, sections, tables and figures.
2. Split the document into logical sections while retaining page references.
3. Convert the text and layout to Markdown using a parser such as PyMuPDF4LLM. Apply OCR to scanned pages and quality checks to tables.
4. Chunk the extracted sections, preserving related captions, units and headings.
5. Embed the chunks and index them together with document ID, revision, page range and original file citation.

For charts and diagrams, retain the original image and caption. Use a vision-language model or multimodal embedding model when the answer depends on visual content. Speech and video can be indexed by transcripts with timestamps and retrieved alongside the underlying media.

## 4. Data representation and RAG

A retrievable chunk should include its text, document ID, source URL or page number, heading hierarchy, language, version, timestamp, access permissions and optional links to its parent section or neighboring chunks. This metadata enables citations, filtering, deduplication and incremental updates.

### Chunking

| Strategy | Advantages | Trade-offs |
| --- | --- | --- |
| Fixed-length | Simple, predictable and easy to batch | Can split a definition, table or code example |
| Structure-aware | Preserves headings, subsections and code blocks | Requires reliable parsing and variable chunk sizes |
| Semantic | Keeps related ideas together using meaning-based boundaries | More expensive preprocessing and harder to tune |

Start with structure-aware chunks of roughly 300–600 tokens, splitting oversized sections and using limited overlap where necessary. Evaluate chunk size with retrieval recall and answer quality. A parent-child approach can index smaller passages and retrieve their larger surrounding section only when helpful.

### Hybrid search and ranking

- **Dense index** — An embedding model maps questions and passages into vectors. An approximate nearest-neighbor index such as HNSW retrieves passages with similar meaning, including paraphrases.
- **Sparse index** — An inverted index with BM25 retrieves exact terms, API names, error codes and version strings.
- **RRF** — Combine the ranks rather than directly comparing incompatible similarity scores. For document d, the score is the sum of 1 / (k + rank(d)) across retrieval lists, with k commonly set near 60. Documents absent from a list contribute zero.
- **Reranker** — A cross-encoder sees the question and candidate passage together and estimates relevance more accurately. Run it only on the top fused candidates to control latency.

An illustrative retrieval configuration searches the top 50 results from each index, fuses the ranks, reranks the best 30 candidates and includes the strongest 5–8 passages within the generation input budget. Measure these settings against labeled queries.

### Prompting and agent behavior

Use a capable instruction-tuned model with a prompt that includes the user intent, the relevant conversation history, retrieved evidence and explicit citation requirements. Route simple, well-supported questions directly through the RAG path. If the question needs current external information, structured calculations or multiple lookups, allow a bounded tool-calling loop with a time and cost budget.

For example, “Why am I getting CUDA out of memory in PyTorch 2.5?” benefits from exact-version sparse matches, dense retrieval for troubleshooting paraphrases and reranking against the actual error. A follow-up asking “Does that apply to inference?” can be rewritten using the conversation history before repeating retrieval.

## 5. Training and transfer learning

Begin with a prompting and RAG baseline. Its errors will reveal whether training the retriever, reranker or generator provides the biggest improvement.

### Training data curation

- Collect verified FAQ pairs, documentation questions, successful support resolutions and human-written examples.
- Generate synthetic questions from authoritative passages with a stronger model. Require supporting evidence and review the answers for factual accuracy, relevance and completeness.
- Include paraphrases, multi-turn follow-ups, exact API names, ambiguous queries, conflicting versions and unanswerable questions. Include hard negative passages for retrieval training.
- Remove sensitive information, duplicates, obsolete answers and low-quality examples. Preserve provenance and access eligibility.
- Split training, validation and evaluation by document or topic and by time where appropriate to reduce leakage. Keep a separate set of recent and difficult production questions.

### Model choice and training paradigms

| Approach | What it improves | Trade-offs |
| --- | --- | --- |
| Prompting + RAG | Immediate access to current knowledge and citations | Retrieval and context quality determine answers |
| Continued pre-training | Domain language, specialized syntax and terminology | High token and compute cost, needs broad clean text |
| Supervised fine-tuning (SFT) | Answer format, instruction following, tool use and abstention | Requires reliable question/evidence/answer examples |
| Preference optimization (DPO or RL) | Helpful, grounded and appropriately concise behavior | Requires validated preferences or a calibrated reward model |
| Distillation | Transfers a larger teacher's behavior to a cheaper student | Student capacity and teacher errors can limit quality |

Use a strong general instruction model as the initial baseline. Select a smaller 7–14B class model for high-volume serving if it meets the quality target. Use LoRA or QLoRA for parameter-efficient SFT before spending on full fine-tuning. Continue to retrieve versioned documentation even after training.

For the retriever, fine-tune an embedding model with relevant question-passage pairs and hard negatives if recall is poor. For ranking, fine-tune a cross-encoder on graded relevance labels. For the generation model, train on grounded answers, proper citations and examples where the correct action is to ask or abstain.

User ratings (1–5 stars) can help construct preference pairs or a reward signal. Combine them with verified evidence, task outcomes and human review because ratings are subjective and biased toward users who choose to respond.

### Distributed training and costs

- For small adapter training jobs, use a pretrained model and one GPU or data-parallel workers. DDP replicates the model and synchronizes gradients.
- When full model parameters, gradients and optimizer states exceed a GPU's memory, use FSDP or ZeRO to shard training state. Tensor and pipeline parallelism can distribute larger models across devices.
- Use BF16, gradient checkpointing and packing of variable-length examples when appropriate. Measure tokens/sec, peak GPU memory, communication overhead and validation quality.
- Estimate training cost from processed tokens, measured aggregate token throughput and GPU-hours. Evaluate on a held-out set before increasing model size or training duration.

## 6. Evaluation and monitoring

Evaluate the system as a funnel so that acquisition, retrieval, ranking and generation failures can be attributed independently.

| Stage | Metrics |
| --- | --- |
| Data acquisition | Coverage, crawl success, extraction accuracy, freshness lag, duplicate and invalid-document rates |
| Intent and query rewriting | Routing accuracy, preservation of user intent and entities, human-rated reformulation quality |
| Retrieval | Recall@K, hit rate, latency and access-filter correctness |
| Ranking | NDCG@K for graded relevance, MRR for first relevant result, precision@K |
| Generation | Answer pass rate, factual accuracy, completeness, groundedness, citation correctness, hallucination rate and appropriate abstention |
| Serving | p90/p99 time to first token, completion latency, error rate, token usage and cost per completed question |
| Business | Conversation success rate, user satisfaction, repeat-contact rate, escalation rate and cost per successful resolution |

Recall@K measures the fraction of relevant labeled passages present in the first K results. NDCG weights highly relevant results more heavily near the top of a ranking. Groundedness measures whether generated claims are supported by the supplied evidence.

Define conversation success as a verified resolution of the user's intent, measured through labeled outcomes, explicit feedback or audited support signals. Track hallucination at the claim level and separately report the share of answers containing unsupported claims.

Build a gold evaluation set that includes common questions, long-tail technical questions, recent documentation updates, different versions and questions with no reliable answer. Annotate relevant source passages and expected answers. Run stage-specific evaluations and end-to-end tests before deploying updated models or indexes.

### Online A/B testing

Randomly assign eligible users or sessions to the existing system or the candidate and retain the assignment across a conversation. Compare verified task success and satisfaction with confidence intervals, using hallucination, latency, escalation and cost as guardrails. Segment by query type, document freshness and language. Run a small canary before expanding traffic and roll back if the guardrail thresholds are breached.

## 7. Deployment and cost efficiency

- Serve the API through a gateway with authentication, rate limits and request IDs. Stream responses using SSE and propagate cancellations to the inference runtime.
- Use stateless orchestration workers, a session store for conversation history and replicated search services. Run dense and sparse retrieval concurrently.
- Serve self-hosted models with vLLM or an equivalent inference engine using continuous batching, prefix caching and quantization validated against the evaluation set. Autoscale from queue depth, token throughput and latency.
- Route easy queries to a smaller model or a verified answer cache and difficult queries to a more capable model. Key caches by model, document version and authorization scope, invalidate affected entries when source content changes.
- Estimate the GPU count using measured prefill and decode throughput under the actual prompt/output length distribution. Include peak demand, utilization headroom, failures and the effect of batching on latency.
- Apply timeouts and circuit breakers to search tools and inference. If evidence is unavailable, return a qualified response or escalate. Keep document- and model-version identifiers in traces so failures can be reproduced.
- Track cost per successful answer, including ingestion, storage, embedding, reranking, generation and support escalation. Reassess model and infrastructure choices against measured quality and cost.

The initial production system can use hybrid retrieval with a general instruction-tuned generator. Add targeted training as evaluation identifies specific gaps, and keep the index refresh pipeline independent of model releases so updated documentation becomes available quickly.

## 8. Data-to-Agent 详解

> 以下为中文补充笔记。模型规格、价格和延迟沿用原笔记的估算与引用口径，部署前需按实际模型、硬件和负载重新验证。

### 一、如何实现实时数据搜索？
核心思路　分层架构（Tiered Data Access）。

#### 常见的三层数据访问架构
**Tier 1 · 结构化查询　·　延迟 <0.1s-1s**

用途　实体精确查找（订单号、状态、用户信息）　·　覆盖大部分简单查询
数据源　GraphQL / REST API + 业务数据库（MySQL / Postgres）+ 缓存（Redis）

**Tier 2 · 实时工具　·　延迟 0.5s-5s**

用途　活数据验证（最新状态、近期变更）　·　覆盖实时上下文
数据源　MCP Server / CLI / 第三方 API

**Tier 3 · 深度分析　·　延迟 1s-10s+**

用途　历史趋势、跨数据源关联分析　·　覆盖复杂问题
数据源　Trino / ClickHouse / 数仓（BigQuery / Snowflake）+ RAG

#### 实现模式
用户提问 → Agent 判断　需要实时数据？还是静态知识？

静态知识 → RAG（预索引的文档向量库）

实时数据 → Tool Call（API/DB 实时查询）

混合型 → RAG + Tool 组合

#### Push vs Pull 模型
数据平台通常设计成双通道。

Pull（拉取）　用户主动提问时，Agent 按需查询数据。

Push（推送）　数据变更主动通知 Agent，适用于实时告警、状态监控。

#### 关键基础设施
3P 数据（物流、支付等第三方系统）　Webhook → 消息队列（Kafka / SQS） → 本地缓存镜像（Redis / DB）。

1P 数据（订单、工单等自有业务数据）　状态变更事件 → Event Bus（Kafka / Pulsar）。

Agent 订阅机制　per-user per-agent 的队列或 topic，通过 SSE / WebSocket 推送给 Agent。

### 二、如何实现 Data-to-Agent？
"Data to Agent" 的核心是给 Agent 提供获取数据的 Tools。

#### 三种 Data-to-Agent 模式
**Context Injection　·　适用于小规模静态知识**

预处理后直接放入 prompt。
优点　简单、可控　·　缺点　占 token，不够新

**Tool-based Retrieval　·　适用于动态数据**

Agent 调用搜索/查询工具。
优点　灵活、实时　·　缺点　依赖 Agent 决策质量

**Event-driven Push　·　适用于监控/告警**

数据变更主动推送给 Agent。
优点　最实时　·　缺点　架构复杂

#### 推荐组合
**Layer 1 · Context（固定注入）**

System prompt + Schema 定义
核心 FAQ 文档（几十条，直接放 context）

**Layer 2 · RAG Tool（按需召回）**

大规模文档库向量检索
Top-K chunk 进入 context

**Layer 3 · Live Tool（实时查询）**

API 调用获取最新状态
数据库查询获取具体数值

### 三、一定要 RAG 吗？

#### RAG vs 全文 Context vs Fine-tuning（页数仅作粗略参考）
**RAG　·　适用条件　知识库 >50 页**

优点　可扩展、可更新、可引用　·　缺点　依赖检索质量

**全文 Context　·　适用条件　知识库 <50 页**

优点　简单、无信息丢失　·　缺点　Token 贵，LLM 可能迷失

**Fine-tuning　·　适用条件　风格/格式要求**

优点　内化知识、低延迟　·　缺点　更新慢、成本高

**RAG + Long Context　·　适用条件　文档中等**

优点　检索缩小范围后全文加载　·　缺点　稍复杂

#### RAG 的取舍
当原始文档很长时，使用 RAG + chunk 更好。

效率　只喂相关 chunk，LLM 不用处理全部。

精度　LLM 面对长 context 容易遗漏。

但 RAG 的 trade-off 是严重依赖检索质量，如果最相关的内容没被检索到，效果反而不如全文。

#### 决策树
你的知识库有多少 token？多久更新一次？QPS 多高？

- &lt; ~200K tokens + 稳定 → 全文放 context + prompt cache（CAG，不需要 RAG）

- &lt; ~200K tokens 但频繁更新 / 高 QPS → Hybrid RAG（cache 频繁失效，全量 token 太贵）

- &gt; ~200K tokens → Hybrid RAG（BM25 + 向量, RRF）+ Reranker + Contextual Retrieval
- 需要全局总结时再加 Hierarchical Summarization

- 跨文档推理 / 精确 ID 查找 / 首轮检索失败 → 升级到 Agentic Search（多轮 grep/关键词 + 语义检索）

#### 为什么不再按页数划分（2026-11 更新）
窗口已经不是瓶颈　主流模型普遍支持 1M 级 context（Gemini、Claude、Kimi K3.1、DeepSeek V4.1）。1 页约 500-800 tokens，200K 约 300 页。

真正的限制是有效上下文　单 needle 检索 >99%，但语义改写 / multi-needle 随长度明显下降（context rot）；RULER 估计有效窗口只有标称的 50-65%。

成本　200K tokens 全文每次查询约 $0.40，prompt cache 后约 $0.02，RAG 约 $0.01（Qdrant 按 Claude 价格估算）。cache 把差距从 ~40x 缩到 ~2x，所以小而稳定、查询频繁的知识库适合 CAG。

质量　全文 73.1% vs RAG 65.4%，但 token 成本 26x（2024 研究）；延迟两者差异不显著（arXiv 2606.20898）。

Contextual Retrieval（Anthropic）　top-20 检索失败率 5.7% → 2.9%（+ contextual BM25） → 1.9%（+ rerank）。

Agentic Search 只作为升级路径　纯关键词工具 + agent 可达传统 RAG 90%+ 效果（AWS, arXiv 2602.23368），但多轮调用延迟最高。

### 四、多模态数据怎么办？

#### 处理策略（数据类型 → 处理方式 → 检索方式）
图片 → LLM 生成描述 → 文本 embedding → 文本相似度匹配描述

PDF 中的图表 → OCR + 表格解析 + caption 生成 → 文本检索

音频 → ASR 转文字 → 文本处理 → 文本检索

视频 → 关键帧提取 + 描述生成 + 字幕 → 文本检索

代码截图 → OCR → 代码文本 → 代码搜索

#### 图片 RAG 方案
Image → LLM 生成 Caption/Description → Embedding（Qwen3-Embedding / BGE-M3） → Vector Store（Milvus / Qdrant / pgvector）

User Query → Query Embedding → Similarity Search → 找到相关描述 → 返回原始图片

#### 关键注意
预生成描述（离线），不要实时生成（延迟太高）。

描述要详尽　包含图表数据、关键元素、上下文。

保留原始文件引用，答案中可以展示原图。

描述质量是核心瓶颈　差的描述 = 检索不到。

#### 多模态 LLM 方案（规模、架构与单并发首个 token 延迟）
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

### 五、预处理数据的好处和坏处

#### 预处理（Offline）与实时处理（Online）
延迟　　离线　查询时极快（已建好索引）　·　实时　查询时需等待处理

成本　　离线　一次处理多次使用　·　实时　每次查询都要计算

质量　　离线　可人工审核、迭代优化　·　实时　无法保证每次质量

新鲜度　　离线　可能过时（取决于刷新频率）　·　实时　永远最新

灵活性　　离线　固定粒度（chunk 大小固定）　·　实时　可按需调整

存储　　离线　需要额外存储空间　·　实时　无额外存储

调试　　离线　可检查中间产物　·　实时　难以复现问题

#### 具体场景分析与建议
Chunking（必须做）　控制粒度、保留语义边界，但可能切断上下文。

生成 Summary（长文档做）　压缩信息、加速检索，但可能丢失细节。

图片 → 文本描述（推荐）　支持纯文本检索，但描述可能不准确。

表格 → Markdown（推荐）　LLM 理解更好，但可能丢失格式含义。

去重/清洗（推荐）　减少噪音、提升质量，但可能误删有用信息。

翻译/标准化（按需）　统一语言/格式，但翻译可能引入错误。

#### 个人经验总结
预处理的核心收益是把 compute 从 query-time 移到 index-time。

Index-time 可以容忍高延迟（分钟级），quality 可以更高。

Query-time 必须 <5s，所以越多工作提前做越好。
