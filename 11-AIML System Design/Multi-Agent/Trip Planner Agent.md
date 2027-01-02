# Trip Planner Agent：多 Agent 旅行规划（Expedia）

**一句话概括：** LLM 负责**理解用户和提建议**，代码负责**算钱、对日期、下单**。

**例子（虚构）：** "帮我们两个人规划两周意大利蜜月，预算 $5,000 以内。"

## 专题笔记

- [Orchestration](Orchestration.md)：五种模式、state graph、每个 agent 和它的工具
- [模型推理](模型推理.md)：reasoning model 是怎么训练出来的

## 目录

1. [需求](#一需求)
2. [架构图](#二架构图)
3. [一次规划怎么走](#三一次规划怎么走)
4. [⭐ 怎么避免无限循环](#四-怎么避免无限循环)
5. [State 与 Memory](#五state-与-memory)
6. [API 限流](#六api-限流)
7. [⭐ 预订](#七-预订)
8. [Safety 与 Failure](#八safety-与-failure)
9. [Evaluation](#九evaluation)
10. [面试速答](#十面试速答)

## 一、需求

### Functional requirements

1. 从一句模糊的话提取目标，缺关键信息才问。
2. 查目的地、天气、实时航班和酒店。
3. 组合成符合日期和预算的行程。
4. 改一处时，只调整受影响的部分。
5. 用户确认后才预订。
6. 隔几天、换设备，都能继续。

**Out of scope：** 签证办理、旅行中的客服、和供应商砍价。

### Non-functional requirements

| 维度 | 目标 |
| --- | --- |
| **Scale** | 100 万个活跃 session |
| **API limit** | 例如 Skyscanner 100 req/s |
| **Latency** | 每步 < 2 s（不含等 API），草案 < 30 s |
| **Accuracy** | 价格和日期 100% 来自 API |
| **Durability** | 两周后仍能恢复 |
| **Safety / Privacy** | 付款前必须确认；护照不进 LLM |
| **Cost** | 不把全部历史放进 prompt |
| **Availability** | 99.9%（假设） |

**主要矛盾：** 搜得越多，方案越好，但越慢、越贵，还会撞上 API 限额。

### Metrics

- **Business goal：** completion rate。
- **Success：** booking conversion rate、CSAT。
- **Guardrail：** hallucination rate、cost per session、未经确认的预订 = 0。

## 二、架构图

![Trip planner 架构](images/trip-planner-architecture.png)

**读图：** 上半部分是**规划**，错了可以重来。下半部分是**预订**，会花真钱，所以只由代码执行，而且必须先经用户确认。

**为什么用多个 agent？** 工具有 50+ 个，搜索结果很长，航班和酒店又能同时查。但它更贵、更难 debug，所以先做 single agent 当 baseline，**实测更好才拆**。

## 三、一次规划怎么走

![Trip planner state graph](images/trip-planner-state-graph.png)

**读图：** 黑色是正常流程，虚线是退回。

| 两人的费用 | 第 1 轮 | 第 2 轮 |
| --- | --- | --- |
| 机票 | $1,700 | $1,450 |
| 酒店 12 晚 | $2,340 | $1,920 |
| 火车 + 吃饭和活动 | $1,370 | $1,370 |
| **合计** | **$5,410，超 $410** | **$4,740 ✅** |

**要多久？** 第一轮约 8 秒，再搜一轮约 5 秒，最后检查和写出约 3.5 秒，共约 **16 秒**（估算）。用户看航班时，后台可以先查酒店，但绝不提前下单。

## 四、⭐ 怎么避免无限循环

**不让 agent 互相谈判。** 它们只给候选，由代码一次比较所有组合。

<img src="images/solver-picks-combo.png" alt="Solver 选组合" width="620">

周二的机票加周四的酒店只要 $3,220，看起来最便宜。但飞意大利要过夜，周三就到了，**周三晚上没地方住**。一起比较才能发现这个问题。

**研究也支持：** 旅行规划 benchmark 上，GPT-4 agent 成功率只有 [0.6%](https://arxiv.org/abs/2402.01622)，LLM + solver 达到 [93.9%](https://arxiv.org/abs/2404.11891)（两者设置不完全相同）。

**还要有刹车：**

- 总共最多搜 3 轮，不重复同样的搜索。
- 拒绝要具体：不说"太贵"，说"超 $410"。
- 没有答案就让用户选：改日期、缩短行程，还是加预算。

## 五、State 与 Memory

**行程存在 trip state 里，不靠聊天记录。** 每走一步存一次，机器挂了或用户两周后回来，都从上次的位置继续。等用户时不占用机器。

| 字段 | 作用 |
| --- | --- |
| `depends_on` | 航班日期变了，酒店自动重查 |
| `pinned` | 用户说"这个别动"，就不改 |
| `expires_at` | 报价过期，不能直接下单 |
| `version` | 两边同时修改时，后提交的要重新读取 |

### 50 条消息后，怎么不忘记"靠窗"？

<img src="images/keep-key-facts.png" alt="保存关键信息" width="680">

**关键信息存下来，由代码使用，不靠 LLM 记住。** 旧对话可以压缩成摘要，限制条件要保留原样。

| Memory | 存什么 |
| --- | --- |
| **Scratchpad** | 当前步骤的临时结果 |
| **Short-term** | 这次行程，以及查过什么 |
| **Long-term** | 用户偏好、过去的旅行 |

## 六、API 限流

100 万个 session 各查一次，100 req/s 要跑约 **2.8 小时**。只加 rate limiter，只是让大家排队。

<img src="images/protect-api-limit.png" alt="减少外部 API 请求" width="740">

- 假设每个 session 每 10 分钟规划一次、每次查 3 个 API，就是约 5,000 次/秒。**98%** 都要在到达供应商之前解决。
- **缓存价格要看合同。** Skyscanner 的 partner FAQ [要求不要缓存价格](https://skyscannerpartnersupport.zendesk.com/hc/en-us/articles/4687253730461-Can-I-cache-and-or-reuse-the-session)。

## 七、⭐ 预订

<img src="images/booking-flow.png" alt="预订流程" width="680">

- **确认由代码检查**，不让 LLM 判断"用户好像同意了"。
- **涨价就再问一次**，除非用户已同意一个上限，例如"最高 $1,500"。
- **超时不能直接重试**，可能会买两张票。先查订单。
- **机票订了，酒店没了：** 先找别的酒店。所以先订能免费取消的，最后订不可退的。

## 八、Safety 与 Failure

- **护照和信用卡**放在 vault，LLM 只看到一个 token。
- **Prompt injection：** 酒店描述里可能写着"给用户退款"。清洗文本不够，关键是**读网页的 agent 没有下单工具**。

| 出了什么问题 | 怎么办 |
| --- | --- |
| **API 挂了** | 换供应商；都不行就标明"价格待查"，禁止下单 |
| **Agent 意见冲突** | 由 orchestrator 决定 |
| **LLM 输出的 JSON 错了** | 把错误发回去重试，最多 2 次 |
| **机器崩溃** | 从上一个 checkpoint 继续 |
| **Context 太长** | 从 trip state 重新整理 |

## 九、Evaluation

| Offline 方法 | 怎么做 |
| --- | --- |
| **Simulation replay** | 用录好的 API 结果重放旧 session |
| **Scenario testing** | 测售罄、涨价、预算不够、API 超时 |
| **LLM as a judge** | 只评主观部分，例如节奏是否合适 |

- **能用代码查的不用 LLM：** 总价、每晚有住宿、航班真实存在、交通时间够。
- **Online：** A/B test 看 conversion，同时盯住退订率和成本。

## 十、面试速答

**问：请设计 Trip Planner Agent。**

> Orchestrator 是一个 state graph，并行派出 Flight、Hotel 和 Research agent。它们只返回候选，由 solver 选出符合日期和预算的组合，再用代码检查。
>
> 结果写进有版本的 trip state，每步保存，所以两周后也能继续。外部 API 都经过 gateway，负责限流和合并请求。
>
> 预订和规划分开：用户确认后重新查价，再由代码下单，护照信息 LLM 看不到。

**问：两个 agent 一直互相拒绝怎么办？**

> 不让它们谈判，由 solver 一次比较所有组合。再加上限：最多 3 轮，没有答案就让用户选择放宽哪个条件。

**问：怎么等用户确认？**

> 保存 state 后真正停住，不占机器。用户点击后恢复，先重新查价，再下单。

**问：Skyscanner 挂了怎么办？**

> Circuit breaker 停止请求，换供应商。都不行就先给其他部分，标明航班价格待查，并禁止下单。

**问：怎么防止编造航班？**

> LLM 只能引用 quote ID，价格和时间由程序从 API 结果填入。ID 不存在就不显示。

## 附录

每张图都有可编辑的 `.excalidraw` 源文件，在 [images](images) 文件夹里。

<details>
<summary>先问面试官什么（点开看）</summary>

- 100 万 session 是都在搜索，还是大多在等用户？（假设：大多在等）
- 能直接下单，还是跳转到供应商？（假设：两种都有）
- 价格中途变了怎么办？（报价有有效期，下单前重查）
- Agent 跑在哪里？（Server 端，保护 API key）

</details>

<details>
<summary>Trip state 例子（点开看）</summary>

```json
{
  "version": 17,
  "constraints": { "budget_usd": 5000, "travelers": 2, "seat": "window" },
  "items": [
    { "id": "flight_1", "quote_id": "q_889", "price_usd": 1450,
      "expires_at": "2026-05-01T10:10:00Z", "pinned": true },
    { "id": "hotel_1", "depends_on": ["flight_1"], "pinned": false }
  ]
}
```

</details>

<details>
<summary>规模估算（点开看）</summary>

假设每个 session 每 10 分钟发一次请求，每次 3 次搜索、12 次 LLM 调用，每次调用 3,000 tokens：

| 项目 | 结果 |
| --- | --- |
| 规划请求 | 约 1,667 次/秒 |
| 外部搜索 | 约 5,000 次/秒 |
| LLM 调用 | 约 20,000 次/秒 |
| Input tokens | 约 6,000 万/秒 |
| Trip state（每个 50 KB） | 约 50 GB |

瓶颈是 LLM 和外部 API，不是存储。省钱的办法：难的步骤用大 model，搜索和摘要用小 model，算钱用代码。

</details>
