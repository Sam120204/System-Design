# RAG Eval 详解

[返回 FAQ LLM 案例总览](Design%20a%20FAQ%20LLM.md)

## 核心原则：按组件分层评估

FAQ LLM 系统的 eval 要按组件逐层拆开。常见做法是 RAG Funnel（漏斗）模型：每一层的问题都会传到下一层，所以最终回答出错时，要能定位是哪一层出的问题。

### RAG Evaluation Funnel

**Data Layer　（知识库质量）**

**Retrieval Layer　（检索质量）**

**Ranking Layer　（排序质量）**

**Response Layer　（回答质量）**

LLM Judge：用另一个大模型按给定标准（rubric）给结果打分，代替大部分人工评审。下文的"LLM Judge 打分"都指这种做法。

## 一、各组件 Metrics 定义

### Layer 1: Data（知识库质量）

**Document Coverage**

覆盖了多少种知识源（帮助中心、售后政策、物流规则、商品详情等）
怎么测　COUNT(DISTINCT doc_type)　·　目标　覆盖高频问题涉及的所有来源

**Content Freshness**

超过 N 天未更新的文档比例
怎么测　按文档最后更新时间统计　·　目标　越低越好，N 按业务定（如 30 天）

**Content Quality**

文档是否写得清楚、有没有过时或互相矛盾的内容
怎么测　LLM Judge（0-100）　·　目标　设一个入库门槛

**Chunking Quality**

分块是否语义完整（一条退款规则没被切成两半）
怎么测　LLM Judge（1-5）　·　目标　越高越好

**Indexing Latency**

文档更新到可被检索的延迟
怎么测　时间差　·　目标　政策类文档要做到小时级到天级

**Index Coverage**

应索引的文档中有多少已被索引
怎么测　indexed / total　·　目标　接近 100%

这一层的检查都可以每日自动跑：遍历已索引文档统计新鲜度和覆盖率，再抽样交给 LLM Judge 评内容和分块质量。

### Layer 2: Retrieval（检索质量）

**Tool-call Precision** — 触发了检索的 query 中，真正需要检索的比例（有没有乱搜）

怎么测　TP / (TP + FP)

**Tool-call Recall** — 需要检索的 query 中，触发了检索的比例（该搜的有没有漏）

怎么测　TP / (TP + FN)

**Query Rewrite Accuracy** — 改写后的 query 是否保留了原意

怎么测　LLM Judge

**Recall@200** — 前 200 个候选中找回的相关文档数，除以该查询全部已标注的相关文档数。如果每题只关心是否命中任一正确文档，应另报 Hit@200。

怎么测　需要 ground truth

**Retrieval Precision** — 召回的 chunk 中有多少是相关的

怎么测　LLM Judge 逐个 chunk 判断

**Context Sufficiency** — 检索到的内容是否足以回答问题

怎么测　LLM Judge

Ground truth：人工确认过的正确答案或正确文档。离线算 recall 必须有它。

两个 Tool-call 指标衡量的是"要不要检索"这一步决策：agent 自己决定调不调检索工具。Tool-call Recall 低的典型后果是模型凭自己的记忆回答售后政策，答出过时的退款时限。

Context Sufficiency 用来区分两类错误：检索到的内容本来就不够，问题在知识库或召回；内容够了但回答还是错，问题在生成。

### Layer 3: Ranking（排序质量）

**Recall@20** — 精排后前 20 个候选中找回的相关文档数，除以该查询全部已标注的相关文档数。

怎么测　和 Recall@200 对比

**NDCG@K** — 正确文档越靠前得分越高

怎么测　标准 NDCG

**Needs Met** — 排在前面的结果是否满足用户需求

怎么测　LLM Judge（1-5）

NDCG（Normalized Discounted Cumulative Gain）：排序指标，正确文档排得越靠前得分越高，满分 1。

召回阶段给出 200 个候选，reranker 从中挑出前 20 个交给 LLM。如果候选集和标注一致，Recall@200 与 Recall@20 的差反映多少相关文档未进入精排后的前 20 名。如果 Recall@200 本身就低，问题出在召回，调 reranker 没用。

### Layer 4: Response（回答质量）

**Groundedness**

回答中每条事实性说法能否在检索到的文档里找到出处
怎么测　LLM Judge　·　需要 ground truth　否

**Faithfulness**

有出处的说法有没有歪曲原文（如把"签收后 48 小时内"说成"7 天内"）
怎么测　LLM Judge　·　需要 ground truth　否

**Hallucination Rate**

至少含一条找不到出处的说法的回答占比
怎么测　由 Groundedness 结果统计　·　需要 ground truth　否

**Relevance**

回答是否切题
怎么测　LLM Judge　·　需要 ground truth　否

**Correctness**

回答结论是否与标准答案一致
怎么测　LLM Judge　·　需要 ground truth　是

**Completeness**

回答是否覆盖了 rubric 要求的要点
怎么测　LLM Judge　·　需要 ground truth　是

**Citation Rate**

回答中是否附带了来源
怎么测　自动检测　·　需要 ground truth　否

是否需要 ground truth 决定了指标能在哪里用：不需要的可以直接跑在生产流量上，需要参考答案的指标可在离线标注集上运行，也可对生产流量抽样后人工补标。

## 二、Online vs Offline Eval

Golden Dataset：一组问题加上人工确认的标准答案和评分要点（rubric），用来做可复现的回归测试。

#### Offline Eval

输入　Golden Dataset

Ground truth　有

优势　精确、可复现、可做回归测试

劣势　覆盖有限，会过时

适合　验证改动效果、上线前把关

#### Online Eval

输入　真实生产流量

Ground truth　无

优势　能发现真实问题，覆盖面广

劣势　没有绝对标准，依赖 LLM Judge 和用户信号

适合　发现问题、监控质量趋势

### Offline Eval 怎么做？

#### Step 1: 构建 Golden Dataset

**方法 A · 人工标注**

收集真实用户问题 → 专家编写标准答案 + rubric

**方法 B · 合成生成**

读取文档 → LLM 生成问题 → LLM 生成答案 → 人工审核 / LLM Judge 打分过滤

**方法 C · 生产流量采样**

从日志中采样高频问题和答错的问题 → 标注正确答案

#### Golden Dataset 格式

question　订单显示已签收但没收到货怎么办?

curated_answer　1. 确认是否被家人或快递柜代收...

context_source　help_center/delivery_issues

rubric　必须提到联系快递员核实、申请「未收到货」售后

#### Step 2: 运行 Eval Pipeline

Golden Dataset 中的每条 question

跑完整 RAG 流程（检索 → 精排 → 生成），记录检索到的 chunk 和回答

LLM Judge 按 Layer 4 的维度打分
对照 curated_answer 和 rubric：Correctness、Completeness
对照交给模型的 chunk 评估 Groundedness 和 Faithfulness。对照用户问题评估 Relevance。

按维度聚合，和上一版本对比，任一维度明显下降就拦截上线

最难判的是 Groundedness。一个回答通常有好几条说法，整段丢给 Judge 问"有没有依据"，Judge 容易被大部分正确的内容带过去，漏掉其中一条编造的时限或金额。常见做法是让 Judge 先把回答拆成独立的说法，再逐条判断，分数由程序按标签统计。

#### Step 3: Groundedness Judge Prompt

```text
你是电商客服回答的审核员。判断「客服回答」中的每一条事实性说法，是否能在「参考文档」中找到依据。

参考文档：
{retrieved_chunks}

用户问题：
{question}

客服回答：
{response}

步骤：
1. 把客服回答拆成独立的事实性说法（时限、金额、操作步骤、政策条件等）。寒暄和道歉不算。
2. 对每条说法打一个标签：
   - SUPPORTED：参考文档明确支持
   - CONTRADICTED：与参考文档矛盾（如文档写 48 小时，回答写 7 天）
   - NOT_FOUND：参考文档里找不到
3. 只依据参考文档判断，不要用你自己的常识补充。

输出 JSON：
{"claims": [{"claim": "...", "label": "SUPPORTED | CONTRADICTED | NOT_FOUND", "evidence": "支持或矛盾的文档原句，没有则留空"}]}
```

这一个 prompt 同时给出三个指标：SUPPORTED 占比是 Groundedness，出现 CONTRADICTED 说明 Faithfulness 有问题，出现 NOT_FOUND 计入 Hallucination Rate。

### Online Eval 怎么做？

#### 方法 1: 用户反馈信号

👍/👎　·　UI 按钮
最直接，但只有少数用户会点

重复提问率　·　用户换个说法再问同一个问题
第一次没答好。追问新问题不算

转人工率　·　用户在 bot 回答后要求转人工客服
用于监控自助体验。按业务要求正确转人工和因答错而被迫转人工应分别统计。

放弃率　·　用户没得到答案就离开
负面信号

#### 方法 2: 自动化 LLM Judge（无需 ground truth）

每日从生产日志抽样，做两类检查：

规则信号：回答里出现"暂时没有相关信息"（知识缺口）、"可能""建议您咨询"之类的含糊措辞、引用的文档超过 N 天未更新。

LLM Judge：用 Step 3 的同一个 Groundedness prompt，使用这次实际交给模型的上下文，再针对用户问题评估 Relevance。可额外逐条核对回答中的引用是否支持对应声明。

低分样本进入人工复查，确认是错的再加进 Golden Dataset。知识缺口信号要回流到 Data 层：同一类问题反复答不上，说明知识库缺文档。

#### 方法 3: Side-by-Side 与 A/B Test

两种方法回答的问题不同，通常先做 Side-by-Side，再做 A/B Test。

Side-by-Side（上线前）：同一个 query 分别用旧版和新版生成回答，交给 LLM Judge 或人工判断哪个更好。两个回答的顺序要随机打乱，避免 Judge 偏向排在前面的那个。

A/B Test（上线后）：按用户分流，一部分用户用新版，比较两组的 👍 率、转人工率、重复提问率。

Net Win Rate：Side-by-Side 中（新版胜的次数 − 新版输的次数）/ 总比较次数。分母包含平局，正值表示该样本中新版净胜。

## 三、完整 Metrics Dashboard 设计

### Topline Metrics（对外汇报）

Positive Feedback Rate　·　👍 / (👍 + 👎)
目标（示例值）　>70%

自助解决率　·　未转人工且未重复提问的会话比例，可作为自助解决率的代理指标。通过满意度反馈或人工抽样区分真正解决与用户离开。
目标（示例值）　持续提升

Net Win Rate　·　每次大版本的 Side-by-Side 结果
目标（示例值）　>0

P50 / P90 Latency　·　响应延迟
目标（示例值）　量级估计：P50 几秒内，P90 十秒左右

Usage Adoption　·　DAU / WAU
目标（示例值）　持续增长

### Operational Metrics（内部监控）

按组件列出指标与告警条件。

#### Data

Document Coverage　→　低于上周

超过 30 天未更新的文档比例　→　超过设定比例（如 20%）

#### Retrieval

Tool-call Recall / Recall@200　→　比上线时的基线明显下降

#### Ranking

Recall@20　→　比上线时的基线明显下降

#### Response

Hallucination Rate　→　>5%

Citation Rate　→　<90%

#### Infra

请求错误率（超时、5xx）　→　>1%

P90 Latency　→　超过 SLO

检索类指标的绝对值取决于知识库和 query 分布，不同系统差别很大，所以告警用"相对基线下降"更稳。

## 四、实施建议

### 评估的演进路径

**V0（上线前）**

50-100 条人工 Golden Dataset + LLM Judge
工具　手动 notebook

**V1（上线后）**

生产流量采样 + 自动 LLM Judge
工具　每日调度任务（Airflow / Dagster）

**V2（成熟期）**

Rolling eval（定期用最新生产流量更新 Golden Dataset）+ A/B Test + 多维 dashboard
工具　Langfuse / Braintrust 等 eval 平台

### LLM Judge 校准方法

抽样 50-100 条，人工打分，计算和 LLM Judge 的一致性（简单一致率，或排除巧合一致的 Cohen's kappa）。

一致性达标（如一致率 >80%）后，用 LLM Judge 代替人工做大规模打分。

不达标就调整 judge prompt（补 rubric、加正反例）或换更强的模型，再重新抽样对比。

长期保留一小部分人工标注，持续校准，防止 Judge 随 prompt 或模型更新漂移。

### 建议的 Eval 频率

Offline Golden Dataset　·　每次模型 / prompt / 检索改动前后
触发条件　代码或配置变更

Online 质量监控　·　每日
触发条件　自动调度

Side-by-Side + A/B Test　·　每个大版本上线
触发条件　上线评审

Data freshness check　·　每日
触发条件　自动告警

Deep dive 分析　·　每周 / 双周
触发条件　质量 review 会议
