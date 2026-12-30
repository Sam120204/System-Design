# Design a FAQ LLM

*Google, Robinhood, Meta*

## 专题笔记

- [Data-to-Agent](Data-to-Agent.md) — 实时数据访问、RAG、多模态和预处理。
- [Model Training](Model%20Training.md) — 训练数据、模型选型，以及 [SFT](Model%20Training.md#sft-是什么)、DPO 和 RL。
- [RAG Eval](RAG%20Eval.md) — 分层指标、离线评测、线上监控和 A/B 测试。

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

Assume a documentation assistant that answers questions about product features, policies, troubleshooting and technical APIs. State the requirements first, then size the system.

### Functional requirements

- Answer questions from approved sources, across multi-turn conversations.
- Cite the original source for each factual answer.
- Ingest websites, CSV files and PDFs, and pick up changes and deletions.
- Say so when the evidence is missing, and escalate uncertain questions to a human or the official support channel.
- Collect user feedback for evaluation and training.

**Out of scope:** performing account actions, and answering questions unrelated to the product.

### Non-functional requirements

- **Quality:** answers are grounded in the sources, meeting the success target below.
- **Latency:** stream the answer and meet the p90 targets below.
- **Freshness:** changed sources reach the index within the windows below.
- **Scalability:** absorb peak traffic and a growing source inventory.
- **Availability:** 99.9% as a starting assumption. If generation fails, fall back to plain search results.
- **Security:** use approved sources only, and treat retrieved text as data rather than instructions.
- **Cost:** route simple questions to cheaper models and cache repeated ones.

### Scale and targets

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
