# Design an LLM Chatbot for Customer Support

*DoorDash, Meta*

## 专题笔记

- [Anti-Hallucination](Anti-Hallucination.md) — 幻觉的原因、三层防御（预防、检测、兜底）与量化评估。
- [AI Agent Handoff](AI%20agent%20handoff.md) — 转人工的触发条件、流程、上下文交接、fallback 与数据追踪。

**相关案例：** [Build a Chatbot to Help Merchants Sell Products](Build%20chatbot%20to%20help%20merchant%20sell%20products.md) — 面向顾客的导购 agent，重点是推荐与实时数据。

## 目录

1. [面试题](#一面试题)
2. [High-level Diagram](#二high-level-diagram)
3. [业务目标与指标](#三业务目标与指标)
4. [Functional Requirements](#四functional-requirements)
5. [Non-functional Requirements](#五non-functional-requirements)
6. [架构图逐个组件讲解](#六架构图逐个组件讲解)
7. [ReAct Agent Loop](#七react-agent-loop)
8. [Escalation Policy](#八escalation-policy)
9. [Multi-language](#九multi-language)
10. [模型选型与微调](#十模型选型与微调)
11. [数据：真实会话和合成场景](#十一数据真实会话和合成场景)
12. [Data Flywheel 与评测](#十二data-flywheel-与评测)
13. [常见失分点、分级与答题顺序](#十三常见失分点分级与答题顺序)
14. [附录：Interview Note 原文](#附录interview-note-原文)

## 一、面试题

为一家线上零售商设计基于 LLM 的客服 chatbot，帮用户处理订单问题：没收到货、取消订单、退换货、查询订单状态等。

题目给出的条件：

- **已有人工客服。** 目标是减少人工成本，不是取消所有人工。所以转人工是系统的正常路径，不能当成异常处理。
- **三个业务目标要同时看。** 降低人工成本，维持或提升用户满意度与复购，控制订单成本（运费、退款等）。
- **能读完整的内部数据库。** 包括客户、订单、商品、成本信息。能读不等于能告诉用户，例如成本价不能出现在回复里。
- **能调用内部 API 执行操作。** 如下单、改单、取消、退款。chatbot 会真的动钱，所以权限、确认和幂等都很重要。
- **需要支持一组指定语言。** 由零售商运营的国家决定。

## 二、High-level Diagram

![Customer Support Agent 系统设计图](images/customer-support-agent.webp)

图中的实线是在线请求路径，虚线是写入日志的路径。下面是同一张架构图的文字版：

```mermaid
flowchart LR
    C[customer] --> API[Chat API / Auth]
    API --> AL[agent loop]
    AL --> CH[conversation history]
    AL --> HS[human support]
    AL --> RAG[RAG]
    AL --> T[Tools]
    T --> ACC[Account API]
    T --> ORD[Order API]
    C -.-> LOG[logging]
    CH -.-> LOG
    HS -.-> LOG
```

**一句话概括：** 用户消息经过鉴权进入 agent loop；agent 带着会话历史反复推理，用 RAG 查政策，用 Tools 查数据和执行操作；解决不了就转人工；全过程写入日志，用来评测和改进系统。

## 三、业务目标与指标

### Business Goal

> solve customer issue with lower cost

这句话有两个条件：问题要**解决**，成本要**降低**。只看成本，最省钱的 bot 就是一个让用户找不到人工的 bot。所以指标分成两组：success metric 是要提升的，guardrail metric 是不能变差的。

### Success metric

| 指标 | 含义 | 怎么算（示例口径） | 注意点 |
| --- | --- | --- | --- |
| **Resolution rate** | 用户的问题真的被解决了 | 已解决会话 / 全部会话 | 要定义"解决"，如用户确认，或 7 天内没有因同一问题再来 |
| **Deflection rate** | 没有动用人工的会话比例 | 未转人工会话 / 全部会话 | 用户放弃离开也会算进来，必须和 resolution rate 一起看 |
| **Cost per resolution** | 解决一个问题平均花多少钱 | （LLM + 基础设施 + 人工成本）/ 已解决会话数 | 分母是"已解决"，回答便宜但没用不会让它变好看 |

例如 100 个会话里有 80 个没转人工，但其中 30 个是用户放弃了。Deflection rate 是 80%，bot 真正独立解决的只有 50%。

### Guardrail metric

| 指标 | 含义 | 防止什么问题 |
| --- | --- | --- |
| **CSAT** | Customer Satisfaction，会话结束后的满意度评分 | 省了钱但用户体验变差。填写率通常不高，样本有偏差 |
| **Return purchases** | 用户**回来复购**（不是"退货"） | 伤害长期留存。它是滞后指标，A/B test 要留足观察时间 |
| **Error rate** | 出错比例：政策讲错、工具调错、操作了错误订单、API 失败 | 自动化带来错误操作 |

Interview note 还要求控制订单成本，所以建议再加一项 **refund / shipping cost per order**。否则 bot 只要见人就退款，resolution rate 和 CSAT 都会很好看。

### Agent scope

Agent 能看到什么、能做什么，由三部分组成：

1. **User context**：当前用户是谁，有哪些订单、地区和语言。用来理解"我的那个包裹"指哪一单。
2. **Knowledge base**：退换货政策、物流规则、FAQ。用来回答"规则是什么"，通过 RAG 访问。
3. **Action APIs**：取消订单、退款、补发。用来真正把事情办了，通过 Tools 访问。

三者缺一不可。以"我的包裹没到，要退款"为例：user context 找到订单，knowledge base 查出退款条件，action API 执行退款。

## 四、Functional Requirements

| # | 需求 | 说明 | 对应组件 |
| --- | --- | --- | --- |
| FR1 | 多轮对话 | 用户用自然语言描述问题，系统记得前文 | Chat API、conversation history |
| FR2 | 查询订单与账户 | 订单状态、物流、账户信息，只能查自己的 | Tools → Order API / Account API |
| FR3 | 回答政策问题 | 依据当前有效的政策回答 | RAG |
| FR4 | 执行操作 | 下单、改单、取消、退换货、退款；高影响操作先向用户确认 | Tools → Order API |
| FR5 | 转人工 | 用户可以主动要求，agent 也可以判断后发起，并带上上下文 | human support |
| FR6 | 多语言 | 支持指定语言；遇到不支持的语言，用用户所在国家的默认语言回复，并列出支持的语言 | agent loop、RAG |
| FR7 | 记录与反馈 | 保存会话、工具调用、结果和用户评分 | logging |

**Out of scope（面试时主动说明）：** 完全取代人工、语音客服、营销推荐。

## 五、Non-functional Requirements

题目没有给具体数字。下表的数字是**面试时可以提出的假设**，需要和面试官确认。

| 维度 | 目标（假设） | 设计手段 |
| --- | --- | --- |
| **Latency** | 首个 token 或进度提示 P95 < 2s；含工具调用的完整回复 P95 < 10s | 流式输出、并行调用只读工具、限制 loop 步数、prompt caching |
| **Availability** | 99.9% | 备用模型；LLM 不可用时降级到固定菜单或人工队列 |
| **Scalability** | 应对大促时的咨询高峰 | Chat API 无状态水平扩展，会话状态外置，按用户限流 |
| **Correctness** | 高影响操作不出现错误执行 | 业务规则由后端代码校验，不依赖 LLM 判断 |
| **Consistency** | 同一笔退款最多执行一次 | 写操作带 idempotency key；操作前重新读取订单状态 |
| **Security** | 不能访问他人数据 | 用户身份由 Auth 注入，不接受 LLM 生成的 `user_id`；工具最小权限；防 prompt injection |
| **Privacy** | 日志不泄露个人信息 | PII 脱敏、访问控制、保留期限 |
| **Cost** | 单次解决成本低于人工 | 简单意图用小模型，限制 token 和步数 |
| **Observability** | 每个回答都能追溯 | 每个会话一个 trace，串起 prompt 版本、检索结果和工具调用 |

最重要的一条原则：**LLM 提议操作，后端决定能不能执行。** 即使模型被诱导说"给他退 1000 元"，Order API 也要校验订单归属、可退金额和退款窗口。

## 六、架构图逐个组件讲解

| 组件 | 做什么 | 设计要点 |
| --- | --- | --- |
| **customer** | 在 App 或网页发消息 | 虚线直连 logging：客户端行为（评分、点击转人工、中途离开）也是重要信号 |
| **Chat API / Auth** | 入口：鉴权、限流、会话管理、流式返回 | 在进入 LLM **之前**确定用户身份，再把身份传给后续的工具 |
| **agent loop** | 大脑：用 ReAct 方式决定回答、检索、调用工具还是转人工 | 设置最大步数和超时，防止死循环 |
| **RAG** | 检索政策、FAQ、商品说明等非结构化知识 | 按国家、语言、生效日期过滤；没有证据就不要编 |
| **Tools** | 工具层：定义参数 schema、校验、超时、重试、审计 | 把读和写分开；写工具需要更严格的检查 |
| **Account API** | 账户信息，如地址、会员等级 | 返回必要字段即可，减少 PII 进入 prompt |
| **Order API** | 查询和操作订单 | 实时数据以这里为准，不要放进 RAG 索引 |
| **conversation history** | 保存完整对话，每轮取出放进 prompt | 图中是单向箭头，实际是**读写双向** |
| **human support** | 接手 agent 处理不了的会话 | 人工的解决过程是优质训练数据，所以也写入 logging |
| **logging** | 汇总线上数据，是 data flywheel 的起点 | 异步写入，不阻塞用户请求 |

**RAG 和 Tools 怎么区分？** "退货期限是几天"是大家共用的规则，走 RAG。"我的订单到哪了"是某个用户的实时状态，走 Tools。"我这单还能退吗"两个都要。

**可以主动补充的一点：** 图里没有画 `agent loop → logging`，但 data flywheel 需要收集 agent internals（工具调用、检索结果等），这些数据只能来自 agent loop。讲图时建议补上这条虚线。

### 请求示例："包裹显示签收了，但我没收到"

1. Chat API 验证登录态，得到 `user_id`，读取会话历史。
2. Agent 调用 Order API，找到最近一笔"已签收"的订单。如果有多笔，就先问用户是哪一笔。
3. Agent 用 RAG 查询该地区"显示签收但未收到"的政策。
4. 政策允许补发或退款，agent 说明选项，请用户选择并确认。
5. 用户选择退款，agent 调用退款工具；Order API 校验资格和金额后执行。
6. Agent 看到**成功的返回结果**后，才告诉用户退款已提交。
7. 如果金额超过自动处理上限，或资格不明确，就转人工并附上摘要。
8. 全过程写入 logging。

## 七、ReAct Agent Loop

> ReAct: thought + action + observation

ReAct = **Rea**soning + **Act**ing。模型不是一次性给出答案，而是边想边查，直到信息足够。

- **Thought**：分析当前状态，决定下一步。
- **Action**：调用一个 API，或给用户发消息。
- **Observation**：如果调用了 API，读取它的返回结果，再进入下一轮。

```text
User:        我想取消昨天的订单
Thought:     需要先找到昨天的订单，并确认是否已发货
Action:      list_orders(date="昨天")
Observation: [{order_id: "A123", status: "processing"}]
Thought:     未发货，可以取消。取消不可逆，需要用户确认
Action:      发消息："找到订单 A123，还未发货。确认取消吗？"
User:        确认
Action:      cancel_order(order_id="A123", idempotency_key="...")
Observation: {status: "cancelled"}
Action:      发消息："订单 A123 已取消。"
```

**停止条件：** 问题已解决、需要等用户回复、达到最大步数、触发转人工。

### 1. Context

每次调用 LLM 时放进去的信息：系统指令、用户信息、**完整对话**、检索结果、工具结果。

- 不放完整对话是典型错误。用户第一句说了订单号，第十句说"那就退了吧"，缺了前文模型就不知道退哪一单。
- 对话超长时，保留最近几轮原文，把更早的内容做成摘要，并把订单号、用户诉求、已承诺事项等关键事实单独以结构化形式保存。

### 2. Prompt engineering

| 要点 | 含义 | 客服场景示例 |
| --- | --- | --- |
| **Role setting** | 规定模型的身份、目标、语气和职责范围 | "你是某零售商的客服助手，只处理订单与售后问题" |
| **Output format control** | 约束输出结构，便于程序解析 | 工具调用必须符合 JSON schema；给用户的回复简短分步 |
| **Few-shot examples** | 给几个输入输出示例，示范期望行为 | 一个正常退款、一个信息不足先追问、一个应当转人工 |
| **Chain-of-thought** | 让模型先分步推理再行动 | 先核对订单、政策、资格，再决定退款。推理内容只供内部使用，不展示给用户 |
| **Guardrails** | 明确禁止事项，并在模型外再做检查 | 不承诺政策外的补偿，不透露成本价。prompt 约束不可靠，要配合输入输出过滤和后端校验 |
| **Dynamic context** | 按当前请求动态拼装 prompt，不把所有内容写死 | 德国用户只注入德国政策；查物流时不加载退款工具说明 |

Prompt 里还要写清楚有哪些工具、何时使用、参数是什么。把固定内容放在前面、动态内容放在后面，有利于命中 prompt cache，降低延迟和成本。

### 3. RAG & tool call

- **RAG**：query 改写 → 检索 → 重排 → 把相关片段放进 context。评测方法见 [RAG Eval](<../FAQ LLM/RAG Eval.md>)。
- **Tool call**：模型输出工具名和参数，由程序校验并执行，再把结果作为 observation 返回。
- **失败处理**：只读操作可以重试；写操作超时后，先查询状态或用同一个 idempotency key 重试，避免重复退款。
- **不可信内容**：检索文档、用户消息和工具返回的文本都是数据，不能当成指令执行。

**Agentic framework：** LangChain、LangGraph、smolagents、LlamaIndex 可以提供工具调用、状态管理和 RAG 的现成组件。框架能加快开发，但权限、确认、幂等和评测仍要自己设计。

## 八、Escalation Policy

转人工要平衡两种成本：**转晚了**，用户越来越生气；**转早了**，人工成本下不来。没有唯一正确的答案，图里的做法是分四步判断。

### 1. Pre-flight check

在 agent 开始处理前先检查：是否属于 bot 的服务范围、语言是否支持、是否属于必须由人处理的类型（如人身安全、法律纠纷、疑似账户被盗）。命中就直接走转人工判断，不浪费几轮对话。

### 2. Trigger detection

对话过程中持续检测触发信号：

- **用户主动要求**："转人工"。这是最强的信号，不应该反复劝阻。
- **用户情绪**：愤怒、多次重复同一问题。
- **Agent 没有进展**：工具连续失败、达到最大步数、找不到政策依据。
- **风险较高**：退款金额超过阈值、疑似欺诈、政策有例外。

模型自报的置信度往往不准，不要单独依赖它，应当结合规则、分类器和历史数据。

### 3. Eligibility check

触发后，判断**现在能不能转、应该转到哪里**：

- **Human handover**：有对应语言和技能的人工在线，就进入人工队列。
- **Fallback**：没有人工可用（非工作时间、队列过长、语言不匹配）时的备选方案，如创建工单、预约回电、告知预计等待时间。不能让用户停在没有下一步的状态。

### 4. Handoff

真正交接。把以下内容一起交给人工，**让用户不用重复说一遍**：

- 问题摘要、相关订单、用户诉求
- 已经查过什么、做过什么操作、结果如何
- 转人工的原因、用户语言和情绪
- 完整对话记录

交接后 bot 停止自动回复和执行操作，避免与人工同时处理同一单。

**阈值怎么定？** 可以比较两边的期望成本：

```text
继续由 bot 处理的成本 = P(bot 失败) × 失败代价（用户不满、流失、错误操作）+ 继续处理的 LLM 成本
转人工的成本         = 人工处理成本 + 排队等待代价
前者大于后者时转人工
```

先用历史数据设定初始阈值，再用 A/B test 调整，并按意图分别设置。查物流可以多试几轮，高额退款应当早转。

## 九、Multi-language

### 1. Cross-lingual retrieval

用户的语言和知识库的语言可能不同。例如用户用西班牙语提问，政策只有英文版。两种做法：用多语言 embedding 直接跨语言检索，或先把 query 翻译成知识库语言再检索。最后用用户的语言回答。

### 2. Language tier

不同语言的流量、数据量和模型质量不同，可以分级支持：

| 级别（示例） | 支持方式 |
| --- | --- |
| Tier 1：流量大、评测达标 | 完整功能，包括自动执行操作 |
| Tier 2：质量一般 | 查询和政策问答；高影响操作转人工 |
| 不支持 | 用该国默认语言回复，并列出支持的语言 |

每种语言都要单独看指标。只看整体平均值，小语种的问题会被英语流量掩盖。

### 3. Locale-aware

截图底部到这里被截断，以下是按字面含义的展开。Locale 是"语言 + 地区"，同一种语言在不同国家规则也不同：

- 政策：退货期限和消费者法规按国家区分，RAG 要按国家过滤。
- 格式：货币、日期、地址。`03/04` 在美国是 3 月 4 日，在英国是 4 月 3 日。
- 表达：称呼和礼貌程度。

地区应来自订单或账户，不能只根据用户使用的语言推断。

## 十、模型选型与微调

模型的硬性要求：工具调用和推理能力强、覆盖所有目标语言、context window 装得下典型长度的会话、许可证允许商用。

### Commercial API 还是 open-weight？

| 考虑因素 | Commercial API | Open-weight |
| --- | --- | --- |
| 模型质量 | 通常开箱即用效果好 | 视模型而定，可通过微调弥补 |
| 成本 | 按 token 付费，低流量时划算 | GPU 固定成本高，流量大且稳定时可能更划算 |
| 部署 | 无需自建 GPU | 需要 GPU 和推理运维能力 |
| 微调 | 仅部分模型支持，选项有限 | 灵活 |
| 数据与许可 | 确认数据使用、留存和地域条款 | 数据留在自己的环境；需检查许可证 |

**建议：** 先用商业模型 + prompt + RAG 上线，跑通评测并积累数据。当有了高质量数据，而且成本或质量确实遇到瓶颈时，再考虑微调。

### Off-the-shelf 还是 fine-tune？

微调适合改善**行为**，如语气、工具调用格式、何时追问。**事实**，如政策和订单状态，应来自 RAG 和 API，因为它们会变。

| | SFT | 偏好优化 / RL（DPO、PPO） |
| --- | --- | --- |
| 数据 | `<prompt, response>` | `<prompt, better_response, worse_response>` |
| 学到什么 | 模仿好的回答 | 哪个更好、哪些行为要避免 |
| 特点 | 简单稳定；依赖多样且高质量的示例 | DPO 直接用偏好数据离线训练；PPO 在线生成回答，用 Reward Model 打分，泛化可能更好但更复杂 |

- 客服场景的 prompt 应包含多轮对话，不能只有单轮问答。
- 推荐顺序是 **SFT → RL**：先学会基本行为，再优化偏好。
- 更多训练细节见 [Model Training](<../FAQ LLM/Model Training.md>)。

## 十一、数据：真实会话和合成场景

数据有两个用途：离线评测（必须），以及 SFT / RL 微调（可选）。

| | 真实会话 | 合成场景 |
| --- | --- | --- |
| 来源 | 历史人工客服日志、上线后的会话 | 用能力强的 LLM 生成，或请外包人员编写 |
| 优点 | 贴近真实分布，有真实的口语、错别字和情绪 | 便宜、快，可以覆盖罕见和危险场景 |
| 缺点 | 含 PII；长尾场景少；人工回答质量参差不齐 | 可能过于干净和礼貌，与真实用户有差距 |
| 适合 | 决定评测集的主要分布，提供训练示例 | 补充长尾、小语种、对抗和新政策场景 |

真实日志不够时，按顺序考虑：相近的公开数据集、人工编写、AI 生成。

### 怎么处理真实会话

1. PII 脱敏，确认数据使用符合用户授权和当地法规。
2. 用人工标注或 LLM Judge 过滤低质量会话，如客服不礼貌、没有解决问题。**用户态度差的会话应该保留**，模型需要学会应对。
3. 标注意图、语言、结果，检查政策是否已经过期。
4. 去重，并按用户或会话切分训练集与评测集，防止泄漏。

### 怎么生成合成场景

先列出维度，再组合，比直接让模型"写 100 个对话"覆盖得更好：

```text
意图（未收到货 / 取消 / 退换 / 查状态）
× 订单状态（未发货 / 运输中 / 已签收 / 已退款）
× 用户特征（耐心 / 愤怒 / 描述不清 / 试图骗退款）
× 语言与地区
× 系统状态（正常 / API 超时 / 政策缺失）
```

**用户模拟器（simulator）：** 让另一个 LLM 扮演用户，给它目标和性格，与 chatbot 在沙盒环境里多轮对话。沙盒使用假订单，对话结束后检查数据库最终状态是否正确，例如应退的退了、不应退的没退。这比只看回答文本更可靠。

模拟器需要用真实会话校准，不能只凭模拟成绩决定上线。

**语言分布：** 允许不均衡，可以以英语为主，因为模型能在语言间迁移能力。但每种支持语言都要有足够的**评测**数据，否则无法知道迁移是否有效。

## 十二、Data Flywheel 与评测

飞轮的意思是：线上使用产生数据 → 数据发现问题 → 改进系统 → 系统更好用，再产生新的数据。

```mermaid
flowchart LR
    A[1. data collection] --> B[2. eval & analysis]
    B --> C[3. improvement]
    C --> D[4. offline / online eval]
    D -->|上线后产生新数据| A
```

### 1. Data collection

| 数据 | 内容 | 用途 |
| --- | --- | --- |
| **Session metadata** | 时间、语言、地区、渠道、模型和 prompt 版本、是否转人工、CSAT | 切分分析，如"某版本在德语上变差" |
| **Conversation content** | 用户、bot、人工说的话 | 判断是否解决、制作训练和评测样本 |
| **Agent internals** | 工具调用及参数、检索到的文档、每步延迟、token、错误 | 定位根因：是没检索到、调错工具，还是生成错误 |

### 2. Eval & analysis

- **Conversation-level metrics**：看整个会话的结果。如 resolution rate、转人工率、CSAT、总轮数、单会话成本。回答"用户的问题解决了吗"。
- **Turn-level metrics**：看每一轮的质量。如工具选择和参数是否正确、回答是否有依据、是否有帮助、是否友好、延迟。回答"哪一步出了问题"。

先用 conversation-level 找出失败的会话，再用 turn-level 定位错误，最后按失败类型归类和排优先级。

### 3. Improvement

按根因选择改法，优先使用成本低的手段：

| 根因 | 改法 |
| --- | --- |
| 政策缺失或过期 | 更新知识库 |
| 检索不到 | 调整 chunk、query 改写、重排 |
| 选错工具或参数 | 改工具描述和 schema，增加 few-shot |
| 转人工过早或过晚 | 调整阈值和触发规则 |
| 行为问题持续存在，且有足够数据 | SFT / DPO |

### 4. Offline / online eval

**Offline eval** 在上线前运行，用来比较候选 LLM 和拦截质量下降。由顶级 LLM 或真实客服对固定输入上的回答评分（有用性、友好度、准确性等），也可以在模拟器里测量任务完成率。LLM Judge 要定期与人工评分对比校准。

图中列了四类评测集：

| 集合 | 是什么 | 用来做什么 |
| --- | --- | --- |
| **Golden set** | 专家标注并审核，数量少、质量最高 | 选型和发布的主要依据，也用来校准 LLM Judge |
| **Silver set** | AI 或弱监督标注，数量大、有噪声 | 扩大覆盖面，看整体趋势 |
| **Regression set** | 过去修复过的 bug 和必须保持正确的场景 | 每次改动都跑，防止旧问题再次出现 |
| **Adversarial set** | 故意攻击：prompt injection、骗退款、查他人订单、诱导不当言论 | 检验安全性；越权类用例应设为零容忍 |

**Online eval** 用 A/B test，让候选 chatbot 服务一部分用户：

- 看 success metric、guardrail metric、退款和运费成本、转人工率。
- 按用户分流，避免同一用户在两个版本间切换。
- 上线顺序：shadow mode（只生成不发送，也不执行写操作）→ 小流量 → 逐步扩大；guardrail 变差就回滚。
- 复购是滞后指标，短期先看 CSAT 和重复联系率。

线上发现的新失败案例，脱敏标注后加入 regression set，飞轮就闭合了。

## 十三、常见失分点、分级与答题顺序

### 常见失分点

- **没有讲评测。** 没有离线评测，就无法保证安全，也无法选模型。
- **没有把完整会话放进 prompt。** 前几句里的关键信息会丢失。
- **没有考虑用 AI 生成或标注数据。** 全靠人工太慢、太贵。
- **只看 deflection rate。** 把用户逼走也会让它上升。
- **让 LLM 决定权限。** 退款资格和数据访问必须由后端校验。

### Leveling

| 级别 | 表现 |
| --- | --- |
| IC4 | 可能需要较多引导 |
| IC5 | 少量提示下得出方案 |
| IC6 | 无需提示，独立完成端到端方案，覆盖所有主要问题 |
| IC7+ | 主动讨论更深入的设计，以及与其他业务和技术组件的配合，如人工排班、反欺诈、模型供应商故障、各国合规 |

### 45 分钟答题顺序（建议）

1. **5 分钟**：澄清目标、范围、指标。
2. **5 分钟**：functional 与 non-functional requirements。
3. **10 分钟**：画架构图，走一遍"没收到货"的请求。
4. **10 分钟**：ReAct、prompt、RAG、工具安全。
5. **5 分钟**：转人工与多语言。
6. **10 分钟**：数据、评测、飞轮，以及模型选型。

## 附录：Interview Note 原文

<details>
<summary>展开原文</summary>

### Description

Design an LLM-based customer support chatbot for an online retailer. The chatbot helps customers resolve problems with their order (order didn't arrive, need to cancel, return/replace, check order status, etc.).

### Question Statement

- Additional context:
  - There are existing human customer support agents. We'd like to reduce spending on their salaries, but don't have a goal of eliminating all human support agents.
  - Goals/metrics:
    - Reduce spend on human support agent salaries.
    - Maintain/increase customer satisfaction and return purchases.
    - Keep order costs (shipping, refunds, etc.) under control.
  - The chatbot has access to the full internal database (customers, orders, product info, cost information, etc.).
  - The chatbot has access to an internal API which supports actions like "place order", "update order", "cancel order", "issue refund", etc.
  - We have a list of languages which need to be supported, based on the countries in which the retailer operates.

### Solution Considerations

- **Evaluation.** Need to decide how we will evaluate our chatbot once we build it.
  - **Offline Evaluation.** Need to have a way to confirm the quality of the LLM before we deploy it to serve real customers. Also, we need to choose between several candidate LLMs before we deploy. Use AI (top quality LLM, commercial API models) or humans (e.g. real customer support agents) score different aspects (helpfulness, friendliness, etc.) of responses generated by the chatbot on a fixed set of input prompts. Can create a simulator with another LLM playing the role of a customer and measure metrics in the simulator.
  - **Online Evaluation.** Run A/B test with the candidate chatbot serving some % of users. Calculate metrics like customer satisfaction, refund/shipping costs, human handoff rate, etc.
- **Prompt Engineering.** Need to use an agentic prompt which clearly describes to the LLM the context, its goals, available tools and how to call them. A good starting point is the ReAct prompt, which asks the LLM to perform several iterations of data retrieval and reasoning before it's ready to make the final decision. Each reasoning step includes: (1) thought (LLMs reflection on current state and possible next actions), (2) action (call an API or send a message to customer); (3) observation (if an API was called, here we observe the result of API call).
- **Agentic Framework.** Need to use an agentic framework to facilitate API calls and information retrieval (RAG, retrieval augmented generation). Open source examples: LangChain, LangGraph, smolagents, LlamaIndex.
- **Model**
  - We need to use a highly capable LLM. It could be a commercial LLM available through an API or an open-weights LLM (need to check license to make sure commercial use is OK). It needs to support all required languages. Needs a long context window to support a conversation of typical length.
  - Follow-up question: how should we choose whether to use commercial or open-weight LLM? [considerations: cost, license, model quality, whether we have good fine-tuning data, availability of GPU data center for deployment]
  - 2 options:
    - Use an off-the-shelf model. No finetuning, use the model as is.
    - Fine-tune a model. Need high-quality domain-specific data for effective fine-tuning. Some commercial models can be fine-tuned, but there's much more flexibility in fine-tuning an open-weights model.
  - **Fine-Tuning.** This is optional, but the model could be fine-tuned to improve its performance on our task. Could fine-tune an open-weights model like Llama directly, or fine-tune a commercial model through a special API (e.g. OpenAI has a fine-tuning API). 2 main ways to fine-tune.
    - Supervised Fine Tuning (SFT). Data has format `<prompt, response>`. The key here is to make sure that we have a diverse set of representative prompts and high-quality responses. The prompts will include multiple conversation turns between support agent and user. The responses should be high-quality.
    - Reinforcement Learning (RL; RLHF). The most popular method is to use pairwise preference data like `<prompt, better_response, worse_response>`. Can use offline methods like DPO or online methods like PPO (requires training a Reward Model).
    - Follow-up question: what's the difference between SFT and RL? [SFT has only positive examples which should be imitated, while RL also shows the model negative examples which should be avoided; online RL like PPO can have better generalization properties and better performance; best to sequence both methods SFT→RL]
- **Data Collection.**
  - Need to collect data for:
    - Offline evaluation/benchmarking.
    - [Optional] Fine-tuning. SFT and/or RL data.
  - **Relevance.** The data should be as close as possible to the chatbot task. Ideally, we use real logs from previous sessions with human customer support agents. If we don't have enough real logs, we can look for similar open datasets, hire contractors to write new conversations or use AI to create data.
  - **Languages.** We need to have a good coverage of languages which the LLM will support. It's OK to have unbalanced coverage with most of the data in "default" language (e.g. English), since LLM can transfer knowledge between languages.
  - **Quality.** We should filter out low-quality data. Can use human contractor labels or AI-generated labels to filter out conversations with impolite/unhelpful support agent behavior.
  - **AI-supported data generation.** Can use highly-capable AI to help generate and filter the data. Can prompt AI to create a diverse set of scenarios which might not be covered in real data.
- **Fallbacks.**
  - The LLM chatbot should be able to hand the conversation over to a human agent. The handoff can be initiated by the customer (if they feel LLM isn't able to solve their problem) or by the LLM (if there's a high likelihood that a human would help substantially better with this query).
  - Follow-up question: how should we decide when to initiate handoff by the LLM? [No single good answer here. We need to balance customer frustration of handing off too late vs extra salary cost of handing off too early.]
  - Non-supported language. If a customer attempts to use a non-supported language, the LLM should respond in the default language for the user's country and give them a list of supported languages.

### Solution Evaluation: Typical pitfalls

- Not considering evaluation. It's very important to be able to evaluate the chatbot offline to ensure safety and perform model selection. Also, having a good sense of metrics helps to decide which quality aspects to focus on.
- Not including the full conversation in the LLM prompt. There can be important details in the first messages without which the LLM can't understand the context.
- Not considering AI generation or labeling for data collection and evaluation. Relying on human-generated data 100% is too slow and expensive in 2025.

### Leveling Guidance

More of a nice to have, don't need guidance for each and every level. Any indicators that may differentiate candidate level. Some examples are shown below, but ideally this section also highlights items specific to the question.

- IC4: Candidate may require significant guidance.
- IC5: Candidate derived solution with minimal prompting.
- IC6: Candidate derived end to end solution with no prompting. Solution covers all major problem spaces.
- IC7+: Candidate independently considers advanced design aspects beyond the ones listed above and interactions with other business and technical components.

</details>
