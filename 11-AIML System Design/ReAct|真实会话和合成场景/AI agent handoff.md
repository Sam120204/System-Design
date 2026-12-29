# AI Agent Handoff 详解

[返回客服 Chatbot 案例总览](LLM%20chatbot%20for%20customer%20support.md)

**一句话概括：** 转人工要做好三件事：**该转时能识别**，**转不了时有下一步**，**转过去后用户不用重说一遍**。

两个术语：

- **Escalation**：决定"需要转人工"这一步。
- **Handoff**：真正把对话连同上下文交给人工客服。

## 目录

1. [什么时候应该转人工](#一什么时候应该转人工)
2. [Escalation Workflow](#二escalation-workflow)
3. [关键设计决策](#三关键设计决策)
4. [Context Transfer](#四context-transfer)
5. [Fallback 分层设计](#五fallback-分层设计)
6. [Handoff Tracking](#六handoff-tracking)
7. [产品原则与用户分层](#七产品原则与用户分层)
8. [评估指标](#八评估指标)
9. [面试速答](#九面试速答)

## 一、什么时候应该转人工

### 显式触发

| 触发来源 | 说明 | 示例 | 处理方式 |
| --- | --- | --- | --- |
| **用户主动请求** | 用户明确要求人工 | "I want to talk to a real person" | 做 eligibility check，再决定 |
| **AI agent 卡住** | 循环、工具反复失败、诊断手段用尽 | 连续 3 轮没有进展 | 自动触发 eligibility check |
| **诊断或规则判定** | 超出 AI 的处理范围，或风险太高 | 法律纠纷、账户被盗、大额赔付 | 跳过资格判断，直接走转人工流程；仍需确认有没有人可接 |

"没有进展"要有可计算的定义，例如连续 3 轮没有得到新信息，也没有完成新操作；或者用同样的参数重复调用同一个工具。

### 隐式信号

用户没有说要人工，但行为表明可能需要：

| 信号 | 含义 | 建议 |
| --- | --- | --- |
| **情绪升级** | "This is ridiculous!" | 主动提供人工选项 |
| **高风险操作** | 涉及钱（退款、赔付）或安全（账户被盗） | 按金额和风险规则判断 |
| **多次尝试失败** | 已按 AI 的建议操作，问题仍在 | 不再重复建议，触发 eligibility check |
| **付费会员** | 把人工客服看作"买到的保障"，对能否联系到人特别敏感 | 降低触发阈值，入口保持可见 |

隐式信号适合用来**提供选项**，不适合直接强制转接，因为情绪识别会误判。

## 二、Escalation Workflow

三个示意工具：

| 工具 | 作用 |
| --- | --- |
| `check_handoff_eligibility` | 检查是否符合转人工条件 |
| `run_diagnostics` | 诊断问题 |
| `create_handoff` | 创建转人工工单 |

```mermaid
flowchart TD
    T[识别到触发条件] --> R{高风险问题?}
    R -->|是| C{有人工可接?}
    R -->|否| P{同一问题已被拒绝<br/>且情况没有变化?}
    P -->|是| N[采取新的行动<br/>或提供离线渠道]
    P -->|否| E[check_handoff_eligibility]
    E -->|ELIGIBLE| H[create_handoff]
    E -->|NOT_ELIGIBLE| X[如实告知 + 替代方案]
    C -->|是| H
    C -->|否| O[高优先级工单 / 回电]
    H -->|成功| D[人工带着上下文接手]
    H -->|失败| O
```

### Step 0：检查是否已被拒绝过

识别到触发条件后，先看本次对话中**同一问题**是否已经检查过。如果结果是不符合，而且情况没有变化，就不重复调用，改用 `run_diagnostics` 继续解决（见 [3.2](#32-被拒绝后不死循环)）。

### Step 1：识别触发条件

- 用户说了 "human agent" / "real person" / "speak with someone"，或其他语言中的同类表达。
- AI agent 陷入循环，或工具反复失败。
- `run_diagnostics` 返回"需要人工"。

### Step 2：检查是否符合条件

- 输入：`user_id`、`issue_type`
- 返回：`ELIGIBLE` / `NOT_ELIGIBLE` + `reason`

`user_id` 由服务端登录态注入，不能由模型填写。资格规则也由后端执行，模型只负责解释结果，否则用户可以靠话术说服模型绕过规则。

### Step 3：按结果分流

- **ELIGIBLE** → Step 4。
- **NOT_ELIGIBLE**（人工容量已满 / 不符合条件）：
  - 如实说明现在无法转接，不要假装没听到请求。
  - 给出替代方案：离线工单、回电预约，或由 AI 换个思路继续解决。

### Step 4：执行转人工

- 调用 `create_handoff`，传递对话摘要、用户问题、已尝试步骤。
- 工具**返回成功后**，再告诉用户 "I've connected you with our support team"。调用期间只能说"正在为你转接"。
- 带上 idempotency key。超时后用同一个 key 重试，避免创建重复工单。

### Step 5：上下文交接

- 人工客服收到完整上下文，包括 AI 做了什么、什么没成功。
- 用户不需要重复说明问题。
- **会话控制权同时转移。** 人工接手后，AI 停止自动回复和执行操作，否则两边可能各退一次款。排队期间，AI 可以继续收集信息，但要说明用户仍在队列中。

## 三、关键设计决策

### 3.1 不主动推销人工，但不隐瞒

| 原则 | 做法 | 原因 |
| --- | --- | --- |
| **不主动推销** | 普通流程中，AI 先专注解决问题，不在每轮回复里提"你可以转人工" | 很多用户会直接跳过 AI，本来能解决的问题也交给了人工 |
| **不隐瞒** | 用户明确要求或满足触发条件时如实回应：能转就转，转不了就说清楚并给替代方案 | 假装没有人工、反复绕开请求，会严重损害信任 |

用户明确要求人工时，AI 最多问**一个**能帮助分配的问题，例如"请问是关于哪个订单？"，不能用来拖延或劝阻。

部分行业和地区对"能否联系到人工"有合规要求，上线前需要确认。

### 3.2 被拒绝后不死循环

**规则：** 一次对话中，对同一问题只检查一次 eligibility，除非情况发生变化。

被拒绝后，不重复调用，也不重复之前的拒绝话术。每一轮回复都要包含之前没给过的新内容：

- 调用 `run_diagnostics`。
- 提出一个新的针对性问题。
- 提供之前没尝试过的操作。

如果已经没有新的办法，就直接创建离线工单或预约回电。**不要为了"有新内容"而编造方案。**

**哪些变化允许重新检查？**

| 变化 | 示例 |
| --- | --- |
| 换了问题 | 从查物流变成账户被盗 |
| 出现新事实 | 诊断后发现金额超过 AI 的审批上限 |
| 容量恢复 | 上次原因是 `capacity_block`，过一段时间可以由**系统**重新检查 |

`policy_denial` 是稳定的结果，重试没有意义；`capacity_block` 是暂时的，永久拒绝就不合理。所以必须保存拒绝原因，不能只存"是 / 否"。

这个限制要由程序中的会话状态强制执行，不能只写在 prompt 里。

## 四、Context Transfer

以"订单显示已签收但没收到货"为例：

```json
{
  "handoff_id": "H-20261105-001",
  "summary": "Order #A12345 marked as delivered on Nov 3, but the user says they never received it.",
  "user_intent": "wants_refund_or_reship",
  "handoff_reason": "amount_exceeds_ai_limit",
  "actions_taken": [
    "Checked order status - delivered, left at parcel locker",
    "Asked user to check the parcel locker and neighbors - not found",
    "Checked refund eligibility - claim window still open, but amount exceeds auto-refund limit"
  ],
  "unresolved_because": "Refund amount exceeds what the AI can approve; carrier investigation needed",
  "commitments_made": [],
  "user_sentiment": "frustrated",
  "language": "en",
  "relevant_assets": {
    "order_id": "A12345",
    "tracking_number": "SF0001234567",
    "delivered_at": "2026-11-03",
    "order_amount": "1299.00",
    "currency": "CNY"
  },
  "transcript_ref": "conversation/abc123"
}
```

| 字段 | 帮人工回答什么问题 |
| --- | --- |
| `summary` | 发生了什么 |
| `user_intent` | 用户想要什么 |
| `handoff_reason` | 为什么转过来，用于分配队列和统计 |
| `actions_taken` | 哪些步骤不用再做 |
| `unresolved_because` | 卡在哪里，应该从哪里开始 |
| `commitments_made` | AI 是否向用户承诺过什么 |
| `user_sentiment` / `language` | 用什么语气和语言沟通 |
| `relevant_assets` | 订单、物流单号等关键数据 |
| `transcript_ref` | 需要细节时查看完整对话 |

**防止摘要出现幻觉：**

- `actions_taken` 和 `relevant_assets` 从工具调用日志生成，不让模型凭记忆写。
- 区分**系统事实**和**用户陈述**。"系统显示已签收"是事实，"用户说没收到"是陈述，摘要不能写成"包裹丢失"。
- 只传处理问题需要的个人信息，不传完整支付信息。

更多方法见 [Anti-Hallucination](Anti-Hallucination.md)。

## 五、Fallback 分层设计

由轻到重，前一层不行再用后一层：

| Level | 名称 | 做什么 | 示例 |
| --- | --- | --- | --- |
| **0** | Self-Correction | 发现自己答错，自动修正 | 生成回复前核对内容与工具返回值是否一致 |
| **1** | Strategy Switch | 换个问法或工具，根据新信息重新规划（dynamic re-planning） | 用订单号查不到，改用手机号查 |
| **2** | Escalate within AI | 交给更强的模型（model routing） | Flash 级（快、便宜）→ Pro 级（能力更强、更慢更贵） |
| **3** | Alternative Resolution | 不能完全解决时提供 workaround | 给出 Help Center 链接或自助入口 |
| **4** | Human Handoff | 检查条件并转人工，带上完整上下文 | 见第二、四节 |
| **5** | Graceful Degradation | 人工也不可用时，提供离线渠道 | 邮件、回电预约、创建工单 |

**不必每次都从 Level 0 走到 Level 5：**

- 账户被盗、人身安全、法律纠纷：直接到 Level 4。
- 用户明确要求人工：直接到 Level 4，不先换模型再试一轮。
- 缺少权限：换更强的模型没有用。Level 2 只能解决**能力不足**，解决不了**权限不足**。

Level 1 和 Level 2 要限制次数，避免用户一直等。

**Level 5 的时限不能编。** "We'll follow up within 24 hours" 必须来自真实的服务承诺（SLA，Service Level Agreement），由系统配置填入。编出来的时限一旦兑现不了，就成了对用户的虚假承诺。

## 六、Handoff Tracking

常见的坑：**只记录成功的转人工。** 失败和被拒绝的请求没有记录，就看不到真实的人工需求。

例如 1,000 次请求中有 600 次成功、300 次因容量不足被拒绝、100 次系统失败。只看成功记录，会以为需求是 600，实际是 1,000。

### 状态机

每一次转人工尝试（attempt）都要记录：

```mermaid
stateDiagram-v2
    [*] --> STARTED
    STARTED --> ALLOWED: 符合条件
    STARTED --> DENIED: 不符合条件 / 容量已满
    STARTED --> FAILED: 检查时系统错误 / 超时
    ALLOWED --> CASE_CREATED: 工单创建成功
    ALLOWED --> FAILED: 创建时系统错误 / 超时
    CASE_CREATED --> [*]
    DENIED --> [*]
    FAILED --> [*]
```

| Reason | 含义 | 所属状态 | 谁来改进 |
| --- | --- | --- | --- |
| `policy_denial` | 不符合条件 | DENIED | 产品与策略团队 |
| `capacity_block` | 没有空闲的人工客服 | DENIED | 客服排班 |
| `system_error` | 技术故障 | FAILED | 工程团队 |
| `timeout` | 请求等待超时 | FAILED | 工程团队 |

同一问题的多次重试要用 `conversation_id` 和 `issue_id` 关联。否则一个用户重试 5 次，会被误算成 5 个人的需求。

### 漏斗

```text
Total Handoff Demand（所有 attempt）
├── Eligibility Allowed
│   ├── Case Created（成功创建工单）
│   └── System Failure（技术失败）
├── Eligibility Denied
│   ├── Policy Denial（策略限制）
│   └── Capacity Block（容量不足）
└── Check Failure（检查阶段技术失败）
```

这些数据可以回答：

- **真实需求与实际满足量**相差多少。
- **容量规划**：需要多少人工，哪些时段和语言缺人。
- **系统可靠性**：技术失败率是多少。
- **策略有效性**：被拒绝的用户，问题最后解决了吗？

**工单创建成功不等于问题解决。** 创建之后还要在工单系统里继续跟踪：

```text
CASE_CREATED → ASSIGNED（已分配）→ CONNECTED（人工已接入）→ RESOLVED（已解决）
                    └→ ABANDONED（用户等不及离开）
```

## 七、产品原则与用户分层

用户研究里常见的结论：如果 AI 只能"回答问题"，不能"帮用户把事办成"，又没有可靠、看得见的人工兜底，上线后可能不是持平，而是加速用户流失。

| 原则 | 说明 |
| --- | --- |
| **Action > Conversation** | 用户要的是把事办成，如直接发起退款，不是陪他聊天 |
| **Human = Insurance** | 人工是"保险"，用户知道它在就安心 |
| **Visible Escalation Path** | 高价值用户需要看得到转人工的入口 |
| **Context-Aware Handoff** | 转人工必须带上下文，不让用户重复说 |
| **Case Tracking** | 转人工后，用户能持续查看工单状态 |

不同用户群的策略：

| 用户类型 | 转人工策略 |
| --- | --- |
| **普通用户** | AI 优先，用户主动请求或满足触发条件时提供人工 |
| **付费会员** | 人工入口始终可见，AI 作为加速器 |
| **高风险订单**（大额、疑似欺诈） | 按金额和风险分层，有优先人工通道 |

分层影响的是**入口位置和排队优先级**。账户被盗这类安全问题，无论用户是否付费都应当优先处理。

## 八、评估指标

| Metric | 定义 | 说明什么 |
| --- | --- | --- |
| **Missed Escalation Rate** | 该转却没转 / 全部该转的会话 | 转得太晚；高风险问题应接近 0 |
| **Unnecessary Escalation Rate** | 不必转却转了 / 全部转人工会话 | 转得太早，浪费人工 |
| **Handoff Success Rate** | 成功创建工单 / 全部 attempt | 需求被满足的比例 |
| **Time to Human** | 从触发到人工接入的时间，看 P50 / P95 | 用户实际等待多久 |
| **Abandonment Rate** | 接入前离开 / 已创建的工单 | 等待是否过长 |
| **Repeat Information Rate** | 人工重复询问已有信息的会话 / 全部已接入会话 | 上下文交接的质量 |
| **Post-denial Resolution Rate** | 被拒后仍解决 / 全部被拒会话 | 拒绝策略是否合理 |

- 前两个指标需要人工标注"该不该转"，而且此消彼长：降低阈值会减少漏转，但会增加不必要的转接。
- **转人工率不是越低越好。** 把入口藏起来也能让它下降，所以要和 resolution rate、CSAT 一起看。

离线测试应包含：不同语言的转人工请求、连续要求人工、容量已满、`create_handoff` 超时、被拒后换了新问题、账户被盗。

## 九、面试速答

**问：怎么设计客服 agent 的转人工？**

> 触发来自三类：用户主动要求、agent 卡住、高风险规则。触发后由后端检查资格和容量，符合就创建工单，不符合就如实告知并给替代方案，不重复拒绝。交接时传结构化上下文，包括已做的步骤和未解决原因，同时让 AI 停止操作。每次尝试都记录，包括被拒和失败的，这样才能看到真实需求。评估时同时看漏转和误转。

**常见追问：**

- **为什么不让用户一开口就转人工？** 很多问题 AI 能更快解决，但用户明确要求时不能反复阻拦。
- **人工全忙怎么办？** 创建工单或预约回电，给出来自真实 SLA 的时限。
- **为什么要记录被拒绝的请求？** 不记录就会低估需求，也分不清是策略、容量还是技术问题。
