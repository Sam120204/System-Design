# Real-time Ingestion 详解：Fact-check Agent 的实时信息检索

[返回案例总览](Real-time%20news%20chatbot%20system%20design.md)

**一句话概括：** 只把新内容抓进来还不够。要让回答真正"最新"，需要四件事：**抓得快**（ingestion）、**标对时间**（metadata）、**把时间交给 model**（context）、**发出前再检查**（final check）。

### 贯穿全文的例子（虚构）

> 帖子（2026-11-20 09:12）："A 市自来水检出某物质，**超标 10 倍**，全市**已停水**！"

真实情况：水务局当天 08:40 通报，检出值为国家限值的 2 倍，只有**东区**暂停供水。

## 目录

1. [为什么会新旧混合](#一为什么会新旧混合)
2. [一条请求怎么拿到最新信息](#二一条请求怎么拿到最新信息)
3. [Ingestion Pipeline](#三ingestion-pipeline)
4. [Checked-claims Store](#四checked-claims-store)
5. [把时间信息交给 Model](#五把时间信息交给-model)
6. [冲突时听谁的](#六冲突时听谁的)
7. [Final Check](#七final-check)
8. [Metrics](#八metrics)
9. [面试速答](#九面试速答)

## 一、为什么会新旧混合

| 原因 | 例子 | 主要在哪里解决 |
| --- | --- | --- |
| **1. Parametric knowledge 过时** | Model 记得"A 市水质常年达标"，拿来补充回答 | Prompt + training |
| **2. Index 里还没有** | 通报已发布，但还没抓到 | **Ingestion** |
| **3. 旧内容排在前面** | 2023 年的年报排在通报前面 | Ranking + 时间 metadata |
| **4. 旧闻新发** | 有人把 2023 年的停水新闻换个日期重发 | 时间抽取 + provenance |

> - **Parametric knowledge**：model 训练时记住的知识，停在 knowledge cutoff。
> - **Retrieved knowledge**：运行时从 search 或 knowledge base 拿到的内容。
> - **Provenance**（溯源）：一条内容最早从哪里、什么时候出现。

**加快 ingestion 只能直接解决第 2 个。** 但第 3、4 个依赖 ingestion 时抽取的时间和出处，所以 **metadata 和速度同样重要**。

第 4 个是 fact-check 特有的：旧闻新发本身就是一类常见谣言。

## 二、一条请求怎么拿到最新信息

![实时检索流程](images/real-time-retrieval.png)

可编辑源文件：[real-time-retrieval.excalidraw](images/real-time-retrieval.excalidraw)

| 步骤 | 做什么 | 例子 |
| --- | --- | --- |
| **1. Split claims** | 拆成 atomic claims，判断时效性 | "超标 10 倍""全市停水"→ time-sensitive |
| **2. Write query** | 加上 entity 和 time range | "A 市水务局 自来水 检测 通报"，最近 3 天 |
| **3. Retrieve** | 三路并行 | 见下表 |
| **4. Rank + read** | 按 relevance、freshness、source quality 排序；抓正文，只留相关段落 | 通报排第一 |
| **5. Judge** | 是不是同一个 event，哪条最新 | 2023 年报：不是同一件事 |
| **6. Final check** | 检查 citation 和时间 | 通过才发出 |

**三路 retrieval：**

| 来源 | 作用 |
| --- | --- |
| **Checked-claims store** | 这条谣言以前查过吗？命中且没过期，直接复用 |
| **Own index** | 官方通报、通讯社、主流媒体、fact-check 机构、平台热帖 |
| **Third-party search API** | 长尾网页 |

**稳定的事实也要搜。** "这种物质是致癌物"不会天天变，但 fact-check 的结论必须有 citation。区别在于**不限制时间范围**，应去找权威机构的长期资料。

**Time range 不要限死。** 只搜最近 3 天，会漏掉国家限值标准，也发现不了"这张图三年前就出现过"。所以至少发两个 query：一个限时间找最新进展，一个不限时间找背景和最早出处。

### Freshness 怎么放进 ranking？

```text
score = relevance × source_quality × freshness
freshness = 0.5 ^ (内容年龄 / half_life)
```

`half_life` 按 query 类型设定（示例值）：

| Query 类型 | half_life |
| --- | --- |
| 突发事件 | 几小时 |
| 一般新闻 | 几天 |
| 背景、历史、标准 | 不衰减 |

先用 relevance 过滤，再考虑 freshness，否则会把"很新但不相关"的内容排上来。

## 三、Ingestion Pipeline

![News ingestion 流程图](images/news-ingestion.png)

可编辑源文件：[news-ingestion.excalidraw](images/news-ingestion.excalidraw)

```text
Sources → Kafka → Fetch + parse → Dedup + cluster → Tag → Index → Hot cache
```

| 步骤 | 做什么 | 常用工具 |
| --- | --- | --- |
| **Queue** | 削峰，失败可以重试 | Kafka |
| **Fetch + parse** | HTML → 正文，抽取标题、作者、时间 | Crawler、headless browser |
| **Dedup + cluster** | 转载归为一簇，标出最早出处 | SimHash / MinHash + embedding |
| **Tag** | 来源等级、语言、地区、entity、event | 规则 + 小模型 |
| **Index** | Full-text + vector，都带时间字段 | Elasticsearch / OpenSearch、Milvus / Qdrant |
| **Hot cache** | 正在发酵的事件，提前算好结果 | Redis |

### 3.1 自建 index 还是第三方 search API？

| | Third-party API | Own index |
| --- | --- | --- |
| **覆盖面** | 广 | 只有选定的来源 |
| **Freshness** | 不可控 | 可控，能做到分钟级 |
| **Metadata** | 通常只有标题、摘要、URL，日期不一定准 | 自己抽取 |
| **成本** | 按次付费 | 前期投入大，边际成本低 |
| **平台内容** | 搜不到或很慢 | 直接接入事件流 |

**两者结合：** 高价值、时效强的来源自建，长尾走 API。面试时说"先用 API 上线，再按访问量把高频来源搬进 own index"，更务实。

### 3.2 Push 还是 polling？

| 方式 | 例子 | 说明 |
| --- | --- | --- |
| **Push** | Webhook、平台内 event stream、WebSub | 最快，但要对方支持 |
| **Polling** | RSS、公告页、sitemap | 定期去问"有新的吗？" |

**RSS 本身是 polling，不是 push。** 只有配合 WebSub 这类协议，才会主动通知。多数官方网站没有 push，所以要高频 polling，并用 `ETag` / `If-Modified-Since` 避免重复下载。

即使有 push，也要保留低频 polling 兜底，因为通知可能丢失。

### 3.3 Recrawl 频率按价值分级

| 内容 | 方式 | 频率 |
| --- | --- | --- |
| **官方公告、突发新闻源** | Push 或高频 polling | 分钟级 |
| **高曝光页面** | 按预测的变化频率 | 小时级 |
| **普通页面** | 定期 | 天级 |
| **存档页面** | 按需 | 周级以上 |

**能省多少？** 假设有 1,000 万个 URL：

```text
全部每 5 分钟抓一次：1,000 万 / 300 秒 ≈ 33,000 次 / 秒

分级：1 万个 × 每 5 分钟    ≈  33 次 / 秒
      99 万个 × 每小时       ≈ 275 次 / 秒
      900 万个 × 每天        ≈ 104 次 / 秒
      合计                   ≈ 412 次 / 秒，约为原来的 1/80
```

频率要**动态调整**：某个 event 突然升温，相关来源自动提高频率，降温后再恢复。同时遵守 robots.txt 和每个网站的 rate limit。

### 3.4 ⭐ 时间抽取：最容易出错的一步

> [!IMPORTANT]
> 时间抽错，旧闻就会变成"最新证据"，后面每一步都会错。

一条内容至少要存四个时间：

| 字段 | 含义 | 例子 |
| --- | --- | --- |
| `published_at` | 发布时间 | 11-20 08:40 |
| `updated_at` | 修改时间 | 11-20 11:00 |
| `event_time` | **内容描述的时间** | 11-20 凌晨取样 |
| `first_seen_at` | 系统第一次见到它 | 11-20 08:43 |

**抽取优先级：** 结构化 metadata（schema.org 的 `datePublished`）> 正文里的日期 > `first_seen_at`。

但 **metadata 是对方自己填的，可以造假**。所以要交叉验证：

- 声称的发布时间，晚于我们**第一次见到同样内容**的时间 → 很可能是**旧闻新发**。
- Metadata 和正文日期相差很大 → 标为 `time_uncertain`，不能当作最新证据。
- 转载页面，追溯到原始出处的时间。
- 图片用 reverse image search，看它最早出现在什么时候。

注意 `first_seen_at` 只说明"**不晚于**这个时间已经存在"。刚加入抓取名单的老网站，所有文章的 `first_seen_at` 都是今天。

### 3.5 Change detection

重爬后比较**正文**，区分是内容真的改了，还是只有广告和评论变了。

内容有实质变化时，例如通报把 2 倍更正为 1.5 倍：

1. 保存新版本，保留旧版本。
2. 重新 index。
3. **引用了旧版本的结论全部失效**，进入重新核查队列。

第 3 步要求每条结论都记录它依赖的 `doc_id + version`。

### 3.6 Dedup 与 provenance

一条消息被上百个账号转载，搜索结果会被刷屏，原始出处反而被挤到后面。Cluster 之后，只返回**一手来源 + 几条有代表性的转载**。

这也影响 corroboration（互相佐证）：**同一篇文章被转载一百次，仍然只算一个来源。**

不要直接删除转载。转载里**被改动的地方**就是证据：通报写"2 倍"，某自媒体转载时写成"10 倍"，正好说明谣言是从哪一步开始的。

## 四、Checked-claims Store

存放已经核查过的 claim 和结论。同一条谣言会在很多帖子里反复出现，复用既省钱，又保证**同一条谣言在不同帖子下得到同样的 verdict**。

**怎么匹配：** 先用 vector search 召回相似的 claim，再由 LLM 判断是不是**同一条**。

**第二步不能省。** 下面这些 embedding 非常接近，verdict 却不同：

| 已核查的 claim | 新的 claim | 能复用吗？ |
| --- | --- | --- |
| A 市自来水超标 10 倍 | A 市的水超标十倍 | ✅ |
| A 市自来水超标 10 倍 | A 市自来水检出值为限值的 2 倍 | ❌ 数字不同 |
| A 市**东区**停水 | A 市**全市**停水 | ❌ 范围不同 |
| 2023 年 A 市停水 | 今天 A 市停水 | ❌ 时间不同 |

所以还要用规则比对 **entity、number、time、location、negation**，任何一项不一致都不能复用。

**什么时候过期：**

- 每条结论都有 TTL：突发事件几十分钟到几小时，稳定事实几个月。
- 依赖的 source 被更正或撤回，立刻失效，不等 TTL。
- `UNVERIFIABLE` 的 TTL 要最短，因为证据可能马上就出现。

外部 fact-check 机构会用 schema.org 的 **ClaimReview** 格式标记文章，可以抓取补充。但任何网站都能自己加这个标记，所以要先核对发布机构是否可信。

## 五、把时间信息交给 Model

Context 里没有时间，model 就分不出哪条是旧的。

**❌ 不好：**

```text
[1] A 市水务局通报：……检出值为国家限值的 2 倍……东区暂停供水……
[2] 某自媒体：……"超标 10 倍"……
[3] A 市水质年报：……各项指标合格……
```

**✅ 好：**

```text
Current time: 2026-11-20 14:30
Post published: 2026-11-20 09:12

Sources (retrieved 2026-11-20 14:29):
[S1] A 市水务局 | official, primary
     published: 2026-11-20 08:40 | event_time: 2026-11-20
     ……检出值为国家限值的 2 倍……东区暂停供水……
[S2] 某自媒体 | repost of [S1]
     published: 2026-11-20 09:05 | event_time: 2026-11-20
     ……"超标 10 倍"……
[S3] A 市水务局 | official, primary
     published: 2023-03-15 | event_time: 2022 全年
     ……各项指标合格……

Your training data has a cutoff. For recent events, rely only on the sources above.
For each source, first check which time, place and scope it describes,
and whether that matches the claim.
```

现在 model 能直接看出：

- **[S3]** 讲的是 2022 年的水质，和这次检测不是同一件事。
- **[S2]** 是 [S1] 的转载，数字还和原文对不上，不能算独立证据。

**时间只是线索，不能单独决定证据是否有效：**

- 国家限值标准发布在事件**之前**，却是判断"超标几倍"的依据。
- 事件**之后**发布的转载，可能只是重复错误的数字。

多个 sources 怎么按 `event_time` 排序，见 [Temporal reasoning](Real-time%20news%20chatbot%20system%20design.md#72--temporal-reasoning多个-event-sources-的解决方案)。

> 一个容易出错的细节："检出值为限值的 **2 倍**"，严格来说是"超出限值 **1 倍**"。中文里"超标 N 倍"常被混用，所以回答应直接写原文说法和具体数值，由代码计算，不让 LLM 换算。

## 六、冲突时听谁的

规则要写进 prompt，并在 training data 里专门放 conflict samples，model 才会稳定照做。

| 情况 | 听谁的 |
| --- | --- |
| **Time-sensitive 的事实**：数字、职位、事件进展 | Retrieved knowledge |
| **稳定的事实**：物理常数、历史日期 | Parametric knowledge 可以帮助发现可疑之处，但结论仍要有 citation |
| **同一 event，时间不同** | 用最新的可靠数据，这是 update，不是 conflict |
| **Sources 之间真的冲突** | 比较证据本身，见下 |
| **冲突解决不了** | 说明哪些来源不一致，判为 **UNVERIFIABLE** |

**比较证据时看四点：**

1. 有没有原始数据？
2. 适用的时间、地点、范围是否和 claim 一致？
3. 来源之间是否独立？
4. 有没有更正或撤回？

Source quality 和时间**只用来排序，不直接决定 verdict**。一手来源也可能只是当事方单方面的说法；较新的报道也可能只是转载。

### 容易忽视：position bias

Model 对 context 不同位置的内容，重视程度不一样。常见现象是**开头和结尾影响更大，中间容易被忽略**，具体因 model 而异。

如果总是先放 knowledge base、后放 search 结果，两者冲突时，**摆放顺序可能悄悄决定了结论**。防御：

- 每条都显式标注来源和时间，要求按规则判断。
- 做 **order-shuffle test**：同样的 sources 换个顺序，verdict 应该不变。变了就说明有 position bias。

## 七、Final Check

回答发出之前，用小而快的 model（Flash 级）加规则检查：

| 检查 | 例子 | 方法 |
| --- | --- | --- |
| **Citation support** | [S1] 里真的写了"东区停水"吗？ | NLI |
| **时间和范围一致** | 用东区的证据去说全市 | LLM + 规则 |
| **Parametric knowledge leakage** | "A 市水质常年达标"，但 sources 里没有 | 逐句找依据，找不到就是 leakage |
| **数字** | 2 倍有没有变成 10 倍 | 代码 |
| **"As of" 时间** | 发展中的事件是否注明截至几点 | 规则 |

不通过 → 删掉该句或重写一次 → 仍不通过 → 降级为"无法核实"。

**最终回答：**

> **部分属实。** A 市水务局今天 08:40 通报，自来水检出值为国家限值的 2 倍，不是"超标 10 倍" [S1]。目前只有东区暂停供水，并非全市 [S1]。截至 11 月 20 日 14:30。

## 八、Metrics

| Metric | 含义 | 注意 |
| --- | --- | --- |
| **Ingestion lag** | 从源站发布到可以被检索，看 P50 / P95 | 按来源等级分开；拆成"发布→抓到"和"抓到→可检索"，才知道慢在哪 |
| **Primary source coverage** | 抽一批 event，关键的一手来源有没有进 index | 和 lag 一起看：**没抓到的内容不会出现在 lag 里** |
| **Timestamp accuracy** | 时间抽取的准确率，人工抽检 | 最值得投入的一项 |
| **Result freshness** | 按"最新 / 部分过时 / 过时"打分 | 人工或 LLM Judge |
| **Stale verdict rate** | 证据已经更新，但仍返回旧结论的比例 | 检验 cache 失效机制 |
| **Checked-claims hit rate** | 复用比例 | 同时看**错误匹配率**，不能只追求命中 |

## 九、面试速答

**问：怎么保证拿到的是最新信息？**

> 新旧混合有四个原因：model 记忆过时、index 没更新、旧内容排在前面、旧闻新发。所以我分四层处理。**Ingestion** 层，高价值来源用 push 或高频 polling，按价值分级 recrawl，长尾走 search API。**Metadata** 层，抽取 `published_at`、`event_time` 和 `first_seen_at`，做 dedup 和 provenance。**Context** 层，把当前时间和每条 source 的时间、来源交给 model。**Final check** 层，检查 citation、时间范围和 parametric knowledge leakage。

**常见追问：**

- **怎么识别旧闻新发？** 比较它声称的发布时间，和系统第一次见到同样内容的时间；图片用 reverse image search。
- **一百个账号都这么说，可信吗？** 先 cluster。如果都转自同一篇，只算一个来源。
- **刚发生、还没有报道怎么办？** 判 UNVERIFIABLE，注明"截至几点"，给很短的 TTL，有新证据就自动复查。
- **官方通报后来更正了怎么办？** Change detection 发现后重新 index，并让所有依赖旧版本的结论失效。
- **为什么不全靠第三方 search API？** Freshness 和时间 metadata 不可控，平台内的帖子也搜不到。
