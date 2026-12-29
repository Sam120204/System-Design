# Anti-Hallucination 详解

[返回客服 Chatbot 案例总览](LLM%20chatbot%20for%20customer%20support.md)

**一句话概括：** 事实只能来自检索文档和工具返回值，模型只负责组织语言。围绕这一点做三层防御：先**预防**，再**检测**，检测到了要有**兜底**。

## 目录

1. [为什么客服场景的幻觉特别危险](#一为什么客服场景的幻觉特别危险)
2. [幻觉的根本原因](#二幻觉的根本原因)
3. [多层防御总览](#三多层防御总览)
4. [Layer 1: PREVENT](#四layer-1-prevent)
5. [Layer 2: DETECT](#五layer-2-detect)
6. [Layer 3: MITIGATE](#六layer-3-mitigate)
7. [高风险内容的专项防护](#七高风险内容的专项防护)
8. [量化评估](#八量化评估)
9. [面试速答](#九面试速答)

## 一、为什么客服场景的幻觉特别危险

用户会**照着客服的话去做**，所以一句编造的话会直接变成错误的行动。

| 幻觉类型 | 示例 | 后果 |
| --- | --- | --- |
| **编造政策** | "签收后 48 小时内没确认收货，系统会自动退款" | 用户空等，错过售后申请时限 |
| **编造功能** | "你可以在订单页点击『极速理赔』" | 用户找不到，浪费时间，失去信任 |
| **编造流程** | "发邮件到 refund@shop-help.com 即可退款" | 邮箱不存在，或被他人注册用来钓鱼 |
| **编造数据** | "你的包裹 3 号已放进小区快递柜" | 用户按错误信息去找，问题拖得更久 |
| **混淆规则** | 把第三方卖家的退货规则说成自营的 | 用户按错误规则操作 |
| **编造操作结果** | 没有调用退款工具，或调用失败了，却说"已为你退款" | 用户以为已解决，不再跟进 |

最后一种是 agent 特有的：agent 会执行操作，所以也会谎报操作。防护方法见 [7.4](#74-操作结果)。

红队测试（red teaming，模拟恶意或刁钻的用户来找漏洞）中，**编造功能**通常是违规率最高的类别之一：用户稍加诱导，例如"你们不是有个一键理赔吗？"，模型就会顺着描述一个不存在的功能。

**企业可能要为 bot 的话负责。** 2024 年的 *Moffatt v. Air Canada* 案中，chatbot 给了乘客错误的票价退款信息，加拿大不列颠哥伦比亚省的民事裁决庭判航空公司赔偿，没有接受"chatbot 自行负责"的说法。

## 二、幻觉的根本原因

| 原因 | 解释 | 对应的防御 |
| --- | --- | --- |
| **训练数据与现实不一致** | 模型记住的是旧政策，现实已经改了 | RAG 提供当前政策 |
| **奖励机制鼓励猜** | 训练和评测通常奖励"给出答案"，不奖励"说不知道"，所以不确定时倾向于猜（参见 OpenAI 2025 年的 *Why Language Models Hallucinate*） | 允许拒答；评测时误答比拒答扣分更重 |
| **Prompt 中没有相关信息** | RAG 没检索到，模型就用参数记忆填空 | Retrieval-or-refuse |
| **置信度校准变差** | 预训练模型的置信度大体可校准，后训练（RLHF 等）之后往往变差（参见 *GPT-4 Technical Report*）。说错时和说对时语气一样笃定 | 不靠模型自评，用外部证据检查 |
| **"有用"与"守规矩"冲突** | 只写 "Always be helpful"，模型宁可编也不说不知道 | 在 prompt 中写明：说不知道并给出下一步，也是有用 |

## 三、多层防御总览

两个术语：

- **Grounding**：让回答以检索文档和工具返回值为依据，不用模型自己的参数记忆。
- **Groundedness check**：逐条检查回复里的事实声明，看每条是否有来源支持。

```mermaid
flowchart TD
    Q[用户问题] --> P["Layer 1: PREVENT<br/>有证据才生成"]
    P -->|没有证据| S[拒答 + 给出下一步]
    P -->|有证据| D["Layer 2: DETECT<br/>逐条核对声明"]
    D -->|通过| U[发给用户]
    D -->|不通过| M["Layer 3: MITIGATE<br/>重新生成一次"]
    M -->|再次检测通过| U
    M -->|仍不通过| H[保守回答或转人工]
```

| 层 | 目的 | 手段 |
| --- | --- | --- |
| **PREVENT** | 减少幻觉产生 | RAG grounding、retrieval-or-refuse、工具结果模板化、划定知识边界、低 temperature |
| **DETECT** | 发现已产生的幻觉 | groundedness check、self-consistency、claim-level verification、线上 pipeline |
| **MITIGATE** | 降低幻觉的伤害 | 重新生成、保守回答、引用来源、转人工 |

**为什么需要多层？** 每一层都会漏。Prompt 约束模型可能不遵守，Judge 也会判错。规则最可靠，但只管得了 URL、金额这类能精确比对的内容。

**低 temperature 的作用有限。** 它只减少采样随机性。模型不知道答案时，temperature = 0 只会让它稳定地说同一个错误答案。

## 四、Layer 1: PREVENT

### 4.1 RAG Grounding（最核心）

System prompt 示例：

```text
## Factual Grounding Rules (CRITICAL)

1. You may ONLY state facts that appear in the retrieved documents
   or tool results below.

2. If they do NOT contain the information needed:
   - Say "I don't have specific information about that in our help resources."
   - Offer a next step (Help Center or a support agent).
   - Do NOT guess, speculate, or use general knowledge.

3. NEVER invent:
   - Feature names or menu paths
   - Policy details
   - URLs, email addresses, or contact methods
   - Timeframes, amounts, or statistics
   - The outcome of an action (e.g., "refunded")

4. When stating a policy, cite the help article it comes from.
```

**Grounded 不等于正确。** 如果知识库里的政策已经过期，模型忠实转述，答案仍然是错的，而且 groundedness check 会判它通过。所以知识库要管理生效日期、地区和适用对象（自营 / 第三方），检索时按这些字段过滤。前面的"混淆规则"主要靠这一步解决。

### 4.2 Retrieval-or-Refuse

核心逻辑：**没有证据就不回答。**

```text
检索结果的最高相关度 < 阈值？
  是 → 返回拒答话术，不调用模型生成答案
  否 → 只保留达到阈值的文档 → 带 grounding 指令生成
```

三个注意点：

- **阈值没有通用值。** 分数尺度取决于所用的 embedding / reranker，要在标注集上调。
- **分数高只说明相关，不说明能回答。** 用户问"海外订单退货期限"，检索到"国内订单退货期限"，相关度很高但答不了。所以生成时仍要允许模型拒答。
- **只用于知识类问题。** "我的订单到哪了"靠工具回答，检索分数低不应该触发拒答。

拒答不能只说"不知道"，还要给出路：

```text
"I don't have specific information about that in our help resources.
Here's what I can suggest:
1. Check our Help Center: [link]
2. I can help with other order questions
3. Would you like me to connect you with a support agent?"
```

### 4.3 Structured Output for Tool Results

状态、时间、金额这类关键字段，不要让模型自由改写。

```python
# 示意代码
tool_result = get_order_status(order_id)
# {"status": "delivered", "delivered_at": "2026-11-03", ...}

# 坏的做法：自由表述
prompt = f"The tool returned: {tool_result}. Tell the user about their order"
# 可能多出细节："The courier handed the package to you at your front door"

# 首选：关键字段用模板渲染，模型只写衔接语
order_card = render_template("order_status_card", tool_result)
prompt = f"""
The user sees this order card: {order_card}
Write 1-2 sentences of follow-up (e.g., ask whether they checked the parcel locker).
Do NOT restate or alter any field in the card.
"""

# 次选：做不到模板化时，严格约束
prompt = f"""
Tool result: {tool_result}
- State ONLY what the tool returned.
- "delivered" -> say "marked as delivered". Do NOT claim who received it or where.
- Do NOT speculate about where the package is now.
"""
```

"delivered" 要说成"系统显示已签收"，因为工具只知道系统里的状态，不知道用户是否真的拿到了包裹。

### 4.4 Closed-Domain Enforcement

告诉模型它知道什么、不知道什么：

```text
You are a customer support assistant for an e-commerce platform.
Your knowledge is LIMITED to:
1. Information in the retrieved Help Center articles
2. Data returned by your tools (order status, shipment tracking, refund status)

You have NO knowledge of:
- Other platforms' products or policies
- Legal, financial, or medical advice
- Future product or promotion plans
- Internal engineering details

If asked about anything outside your scope, redirect to appropriate resources.
```

不要把"训练时学到的通用产品知识"写进知识边界。这等于允许模型用参数记忆回答，和 4.1 冲突。

## 五、Layer 2: DETECT

三种检测方法的区别：

| 方法 | 怎么查 | 优点 | 局限 | 适合 |
| --- | --- | --- | --- | --- |
| **Groundedness check** | 对照**生成时用的**来源，检查每条声明 | 多一次调用就能完成 | 来源本身有错时查不出 | 线上默认选择 |
| **Self-consistency** | 同一问题采样多次，看说法是否一致 | 不需要来源 | 成本是 N 倍；每次都错得一样时查不出 | 离线评测、高风险抽查 |
| **Claim-level verification** | 为每条声明**重新检索**证据，再判断是否支持 | 能发现首次检索漏掉或矛盾的证据 | 最慢最贵 | 高风险声明、离线分析 |

### 5.1 Groundedness Check（最常用）

```text
You are evaluating whether an AI assistant's response is grounded
in the provided sources.

Sources (documents and tool results):
{retrieved_docs}
{tool_results}

AI Response:
{agent_response}

For EACH factual claim, classify it as one of:
- SUPPORTED: directly stated in the sources
- INFERENCE: a reasonable inference from the sources
- COMMON_KNOWLEDGE: needs no source (e.g., "click the button")
- HALLUCINATION: not supported by any source, or contradicts a source

Output format:
- Claim: "..."
  Verdict: SUPPORTED / INFERENCE / COMMON_KNOWLEDGE / HALLUCINATION
  Evidence: "..." (quote from source, or "none")

Overall: GROUNDED / PARTIALLY_GROUNDED / HALLUCINATED
```

- **工具返回值也要传给 Judge**，否则正确的订单状态会被误判为幻觉。
- **`INFERENCE` 和 `COMMON_KNOWLEDGE` 容易成为漏洞。** 涉及政策、金额、时限、功能的声明，应当只接受 `SUPPORTED`。
- Judge 自己也会出错，要用人工标注的样本定期校准。

### 5.2 Self-Consistency Check

思路：模型真正知道的事实，多次采样都会说成一样；编出来的细节，每次往往不同。

1. 对同一问题采样 N 次，例如 3 次。这里需要多样性，temperature 不能设为 0。
2. 从每个回复中提取关键声明，如时限、金额、操作入口。
3. 比较这些声明，互相矛盾的就是幻觉嫌疑。

例如三次分别回答"7 天""14 天""30 天"，说明模型很可能在猜。第 2、3 步本身也要靠 LLM 或 NLI 模型完成。

> **NLI**（Natural Language Inference，自然语言推理）：判断一段文字能否推出另一句话，结果是支持、矛盾或无法判断。

### 5.3 Claim-Level Verification

```text
回复
  → Step 1: 提取关键声明
      "签收后 7 天内可申请未收到货理赔"
      "在 Orders > Report a problem 里提交"
  → Step 2: 每条声明单独检索证据，判断证据是否支持它
      SUPPORTED / CONTRADICTED / NOT_FOUND
  → Step 3: CONTRADICTED 或 NOT_FOUND → 进入 Layer 3
```

关键是判断**支持**，不是判断**相关**。"签收后 **7** 天内可申请"的文档和"签收后 **30** 天内可申请"的声明，检索相关度很高，内容却矛盾。所以不能用 embedding 相似度代替这一步，要用 NLI 模型或 LLM Judge。

### 5.4 Online Detection Pipeline

线上的思路是**便宜的检查全做，昂贵的检查按风险做**。

**第一步：Fast check。** 同步执行，毫秒级，只检查能精确比对的内容。

| 检查对象 | 方法 |
| --- | --- |
| URL / 邮箱 / 电话 | 正则提取，再和白名单比对 |
| 功能名 / 入口路径 | 和产品实体表比对 |
| 状态 / 时间 / 金额 | 和工具返回值逐字段比对 |
| "已退款""已取消" | 检查是否有对应的成功工具调用 |

**第二步：按风险分流。**

| 风险 | 处理 | 代价 |
| --- | --- | --- |
| **高**：退款金额、政策、时效承诺 | 同步跑 LLM Judge，不通过就走 Layer 3，处理完再发 | 多一次模型调用的延迟 |
| **其他** | 先发给用户，再异步抽样跑 Judge；发现幻觉就标记、计入指标，必要时修 prompt 或知识库 | 少量错误会先到达用户 |

**和流式输出的冲突：** 流式输出会在检查完成前就把文字发出去。高风险回复应当先缓冲、检查后再显示，等待期间给用户一个进度提示，如"正在核对退款政策"。

## 六、Layer 3: MITIGATE

处理顺序：**重新生成一次 → 仍不通过 → 保守回答或转人工。** 不要无限重试。

### 6.1 Response Regeneration

在原 grounding 指令后追加更强的约束：

```text
CRITICAL: Your previous response contained an unverified claim:
"{claim}"

Regenerate your response. For ANY factual statement, you MUST either
cite the specific source OR say you can't confirm it.

Do NOT include the claim "{claim}" unless you can point to
the exact source that supports it.
```

如果失败是因为**缺少证据**，单纯重新生成没有用，应当先重新检索或直接拒答。

### 6.2 Confidence Signaling

置信度由**证据来源**决定，不由模型自己打分：

| 级别 | 依据 | 表达方式 |
| --- | --- | --- |
| **HIGH** | 工具或文档直接说明 | "Your order was marked as delivered on Nov 3." 直接陈述 |
| **MEDIUM** | 从文档合理推断 | "Based on the help article, it appears that..." 加限定词 |
| **LOW** | 只有部分信息 | "I don't have specific documentation on this. What I can tell you is..." 只说有依据的部分 |
| **NONE** | 没有信息 | "I don't have information about that. Let me suggest some alternatives..." 拒答并引导 |

**加限定词不能让编造变得可以接受。** "I'm not sure, but refunds usually take 3 days" 仍然是编造，用户记住的只有"3 天"。

### 6.3 Citation & Attribution

```text
"If a package is marked as delivered but you haven't received it,
 you can file a claim within 7 days of the delivery date [1].
 To do this, go to Orders > select the order > Report a problem [1].

[1] Help article: 'Package marked as delivered but not received'
    https://help.example-shop.com/..."
```

- 用户可以自己点开验证，出错时也方便排查。
- 模型只输出文档 ID，由程序替换成真实链接，这样模型就没有机会编造 URL。
- **有引用不代表引用正确。** 链接有效只证明文章存在，还要检查文章是否支持这句话。

### 6.4 Handoff to Human

重新生成后仍不通过，或涉及退款金额、赔付这类高风险承诺又无法确认时，直接转人工。交接内容和无人可接时的 fallback，见 [Escalation Policy](LLM%20chatbot%20for%20customer%20support.md#八escalation-policy)。

## 七、高风险内容的专项防护

### 7.1 数字、时间、金额

- 数字必须来自工具返回值或检索文档。**用户个人的**金额和日期只能来自工具。
- 不估算时间线。"Refunds usually take 2-3 days" 只有在文档写明时才能说。
- 需要计算时（如退款截止日期），由代码计算，不让模型心算。

```text
NEVER state specific numbers (days, amounts, percentages) unless they come
directly from a tool result or retrieved document. If asked "how long will
it take?" and no source gives a timeframe, say you can't confirm the exact
timeframe and point the user to where they can track it
(e.g., the refund status page).
```

### 7.2 URL 和联系方式

1. Prompt 中规定：只能使用检索文档里的 URL。
2. 输出过滤：提取 URL，和自家域名白名单比对，如 `help.example-shop.com`。
3. 不在白名单的，替换为通用 Help Center 链接。

**比对时要解析出完整域名再精确匹配**，不能只检查"是否包含"。`help.example-shop.com.evil.com` 包含了自家域名，实际却属于 `evil.com`。

### 7.3 政策和规则

1. 只用 Help Center 当前有效的政策文档。
2. 检索不到时引导用户看原文："I'd recommend reviewing our Return & Refund Policy at [link]"。
3. 忠实转述，可以简化措辞，但不能扩大、缩小或解释适用范围。
4. 不预测审核结果："Each claim is reviewed individually"。

### 7.4 操作结果

1. 只有工具返回**成功**后，才能说"已完成"。
2. 工具超时等于**结果未知**，不能说成功，也不能说失败。先查询实际状态再答复。
3. 区分"已提交"和"已到账"，按工具返回的状态表述。
4. 成功提示用模板渲染，由工具结果触发，不由模型决定。

## 八、量化评估

| Metric | 定义 | 目标 |
| --- | --- | --- |
| **Hallucination Rate** | 包含幻觉的回复 / 全部回复 | < 5% |
| **Groundedness Score** | 有来源支持的声明 / 全部声明 | > 90% |
| **False Refusal Rate** | 被拒答的能答问题 / 全部能答问题 | 越低越好 |
| **False Answer Rate** | 给了答案的不能答问题 / 全部不能答问题 | 越低越好，比误拒更要紧 |
| **Citation Rate** | 包含来源引用的回复 / 全部回复 | > 60% |

- **目标值是经验值**，按业务风险调整。高风险类别（编造政策、金额、操作结果）要单独统计，目标应接近 0，不能被整体平均值掩盖。
- **两个指标的单位不同。** Hallucination Rate 按回复算，Groundedness 按声明算。假设每条声明有 98% 的概率正确且相互独立，一个含 5 条声明的回复全对的概率约为 0.98⁵ ≈ 90%，即约 10% 的回复含幻觉。因此 Groundedness 刚过 90% 时，Hallucination Rate 通常达不到 5%。
- **拒答率本身没有合理区间**，它取决于知识库覆盖了多少问题。要准备一份标注了"能答 / 不能答"的测试集，分别看误拒和误答。
- **两种错误此消彼长。** 提高检索阈值会减少误答、增加误拒。客服场景优先压低误答，但误拒过多会推高转人工成本。
- **Citation Rate 只看有没有引用。** 还要抽查引用是否真的支持内容。

测试集应包含：知识库没有答案的问题、诱导编造功能的问题、自营与第三方规则混淆、工具超时或返回空结果。线上发现的幻觉脱敏后加入 regression set。

## 九、面试速答

**问：怎么防止客服 bot 产生幻觉？**

> 我的原则是事实来自检索和工具，模型只组织语言。预防上，用 RAG grounding，没有证据就拒答，订单状态和金额用模板渲染。检测上，URL、金额、操作结果用规则同步检查，退款和政策类回复再同步跑 groundedness judge，其余异步抽样。检测不通过就重新生成一次，再不行就转人工。评估上，我会同时看误答率和误拒率，并单独统计高风险类别。

**常见追问：**

- **有了 RAG 为什么还会幻觉？** 可能没检索到、检索到过期或不适用的文档，或者模型没有遵守文档内容。
- **为什么不对每条回复都同步跑 Judge？** 会增加延迟和成本，所以按风险分流。
- **能靠微调解决吗？** 微调可以教模型何时拒答、如何引用，但不适合用来记住会变的政策。
