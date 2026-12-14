# 一次 LLM 请求的生命周期

## 1. life of a request

从系统视角看，一次 ChatGPT 请求大致会经过：

```text
Client -> API Gateway -> Session Manager
       -> Message Queue -> Inference Service
       -> Model -> Streaming Response
```

![LLM serving 系统全景白板](images/request-lifecycle.png)

这条链路里最重要的两个目标指标是：

- **Throughput（吞吐量）**：单位时间内能处理多少请求、多少 token，常见写法是 requests/s 或 tokens/s。
- **Latency（延迟）**：用户等待多久能看到结果。对大模型服务来说，延迟通常要拆成首 token 延迟和后续 token 延迟。

## 2. system components

### API Gateway

API Gateway 是请求入口，负责鉴权、路由、限流前置检查、协议转换、日志等通用能力。

Gateway 解决的是"外部流量如何安全、稳定进入系统"，不是"模型如何更快生成 token"。

### Rate Limiter

Rate Limiter 是限流器，用来限制用户、组织或 API key 在一段时间内的请求量。它保护后端推理集群，避免单个用户或突发流量把 GPU 资源打满。

常见限流维度包括：

- requests per minute：每分钟请求数。
- tokens per minute：每分钟输入和输出 token 数。
- concurrent requests：同时进行中的请求数。

### Session Manager

Session Manager 管理会话状态。对于聊天产品，它需要知道某个用户当前对话的上下文、历史消息、权限、会话 ID 等。

推理模型本身通常是无状态的：你给它 prompt，它生成回答。所谓"多轮对话记忆"，大多是系统把历史消息重新组织进上下文，再送给模型。

### Cache Store (e.g. Redis)

Cache Store 常用于存储近期会话状态、上下文片段、请求状态和短期缓存。它的优势是低延迟、读写快，适合在请求链路中使用。

### WAL / Write-Ahead Log

WAL 是 Write-Ahead Log，中文常译为预写日志。核心思想是：在真正写入数据库之前，先把变更记录到一份顺序日志里。这样即使服务崩溃，也可以通过日志恢复。

在聊天系统里，用户消息和模型回复可以先进入 WAL，再异步落库。这样主链路不必等慢速数据库写入完成。

### Message Queue

Message Queue 是消息队列，用来缓冲请求、削峰填谷、解耦上游业务服务和下游推理服务。

队列还有一个重要作用：调度器可以从队列里挑选合适的请求组成 batch，提高 GPU 利用率。

### Inference Service

Inference Service 是真正调用模型、执行 prefill/decode、管理 KV Cache、调度 batch 的服务。它通常是推理系统的核心边界。

它通常要处理：

- tokenizer / detokenizer。
- 模型权重加载。
- KV Cache 分配和释放。
- batching / continuous batching。
- 流式输出。
- GPU 资源调度。

## 3. model input output

### Token

Token 是模型处理文本的基本单位。一个 token 不一定等于一个英文单词，也不一定等于一个中文字符。Tokenizer 会把文本切成 token ID，模型看到的是 token ID 序列。

例如一句话进入模型前，会先变成：

```text
"Hello world" -> [token_id_1, token_id_2, ...]
```

推理成本、上下文长度、吞吐量、计费、延迟都通常按 token 计算。

### Tokenizer

Tokenizer 是把文本转换成 token ID 的组件。它定义了模型的"字典"和切分规则。不同模型可能使用不同 tokenizer，所以同一句话在不同模型里可能对应不同 token 数。

### Embedding

Embedding 是把离散 token ID 转换成连续向量的过程。token ID 本身只是编号，模型无法直接理解编号之间的语义关系；embedding 层把每个 token 映射成一个高维向量。

可以把 embedding 看作模型计算的第一步：

```text
token IDs -> embedding vectors -> Transformer layers
```

### Detokenization

Detokenization 是把模型输出的 token ID 转回文本的过程。流式输出时，模型每生成一个或几个 token，服务端就可以把它们 detokenize 后推给用户。

### Sampling

Sampling 是从模型预测的概率分布里选择下一个 token 的策略。模型每一步都会给出"下一个 token 是谁"的概率，sampling 决定实际选哪个。

常见参数包括：

- temperature：控制随机性，越高越发散。
- top-k：只从概率最高的 k 个候选里选。
- top-p / nucleus sampling：只从累计概率达到 p 的候选集合里选。

在系统设计里，sampling 影响输出质量，也影响生成是否可复现。

### Autoregressive Generation

Autoregressive generation 是自回归生成。GPT 类模型一次只预测下一个 token，然后把新 token 拼回上下文，再预测下一个 token。

生成过程可以写成：

```text
prompt -> token_1 -> token_2 -> token_3 -> ...
```

这个机制解释了为什么推理不能像普通批量计算一样一次性生成完整答案，也解释了 KV Cache 为什么重要。

## 4. transformer and attention

### Transformer

Transformer 是现代大语言模型的核心架构。它由多层 Transformer block 堆叠而成，每层通常包括 attention、feed-forward network、残差连接和归一化。

推理时，请求会经过一层又一层 Transformer，每一层都会产生新的中间表示。

![Transformer LLM 内部结构](images/transformer-architecture.png)

### Transformer Block

Transformer block 是 Transformer 的基本层。每个 block 通常包含：

- Multi-Head Attention：让 token 读取上下文信息。
- Feed-Forward Network：对每个 token 的表示做非线性变换。
- Residual connection：残差连接，帮助深层网络稳定传播信息。
- LayerNorm / RMSNorm：归一化，稳定数值范围。

### Feed-Forward Network / FFN

FFN 是前馈网络。Attention 负责"token 之间互相看"，FFN 负责"每个 token 自己内部做变换"。在很多大模型里，FFN 消耗大量参数和计算。

### Self-Attention

Self-Attention 是让同一段序列里的 token 彼此建立关系的机制。每个 token 会根据 query、key、value 去决定应该关注哪些历史 token。

简化理解：

- Query：当前 token 想找什么信息。
- Key：每个 token 声明自己有什么特征。
- Value：每个 token 真正提供给别人读取的内容。

### Query / Key / Value

Q、K、V 是 attention 里的三个向量。它们都来自当前 token hidden state 的线性投影。

对于某个 token：

```text
hidden state -> Wq -> Q
hidden state -> Wk -> K
hidden state -> Wv -> V
```

Attention 会用 Q 和 K 计算相关性，再用这个相关性加权读取 V。

### Attention Score

Attention score 是 Q 和 K 的相似度，常见计算形式是 QK^T。score 越高，说明当前 token 越应该关注对应位置的 token。

这一步之后通常会经过 softmax，把分数转成权重。

### Multi-Head Attention / MHA

MHA 是多头注意力。它把 hidden dimension 分成多个 attention head，让模型可以从不同角度关注上下文。

直观理解：一个 head 可能关注语法关系，另一个 head 可能关注实体指代，还有一个 head 可能关注格式结构。

### GQA / Grouped-Query Attention

GQA 是分组查询注意力。它让多个 query head 共享较少数量的 key/value head，从而减少 KV Cache 的显存占用。

GQA 的价值不只是模型结构变化，更重要的是它直接降低推理服务里的 KV Cache 内存。

### MQA / Multi-Query Attention

MQA 是多查询注意力。它让所有 query head 共享同一组 key/value head，KV Cache 更小，decode 更快，但模型表达能力可能受到影响。

可以把 MHA、GQA、MQA 按 KV head 数量从多到少排列：

```text
MHA: 每个 query head 都有自己的 K/V
GQA: 一组 query head 共享一组 K/V
MQA: 所有 query head 共享一组 K/V
```

### MLA / Multi-Head Latent Attention

MLA 是 DeepSeek v2/v3 等模型中使用的 attention 优化方向。它通过更紧凑的 latent 表示减少 KV Cache 占用。

## 5. KV Cache 相关术语

### KV Cache

KV Cache 是推理过程中保存历史 token 的 Key 和 Value 的缓存。自回归生成时，每一步新 token 都要关注之前所有 token。如果每次都重新计算所有历史 token 的 K/V，会造成大量重复计算。

KV Cache 的做法是：

- prefill 阶段：把 prompt 中所有 token 的 K/V 计算出来并缓存。
- decode 阶段：每生成一个新 token，只计算这个新 token 的 K/V，然后追加到 cache。

KV Cache 是推理系统的核心抽象，因为它同时解释了：

- 为什么推理可以避免重复计算。
- 为什么上下文越长显存越贵。
- 为什么并发数会被显存限制。
- 为什么 prefill 和 decode 的系统行为不同。

without kv cache：

![Without KV cache — 冗余计算](images/attention-without-kv-cache.png)

with kv cache：

![With KV cache — 复用历史 K/V](images/kv-cache.png)

### Context Window

Context window 是模型一次能看到的最大 token 数。

上下文窗口越大，不代表每个请求都一定消耗最大显存；实际消耗取决于当前请求已经进入 cache 的 token 数。但服务端容量规划通常要考虑最坏情况或高分位情况。

### Prefix / Prefix Sharing

Prefix 是多个请求共享的前缀上下文，例如稳定的 system prompt、工具定义、固定模板等。Prefix sharing 是让多个请求共享相同前缀的 KV Cache，避免重复计算。

它要求输入 token 序列从开头开始完全一致，只要中间有一个 token 不同，后面的 cache 通常就不能直接复用。因此系统设计上要注意 prompt 组织方式：

- 固定 system prompt 放前面。
- 工具 schema 尽量稳定。
- 用户动态信息放后面。

### Paged Attention

Paged Attention 把 KV Cache 切成固定大小的 block，用类似操作系统页表的方式管理。它解决的是 KV Cache 显存碎片和动态分配问题。

没有分页时，不同请求长度不同，显存容易出现碎片；Paged Attention 让 serving system 更容易做 continuous batching 和长上下文管理。

### Quantization

Quantization 是量化，把 FP32、FP16 等高精度数值表示换成 FP8、INT8、INT4 等低精度表示。推理场景下主要有两类量化：

- 权重量化（Weight Quantization）：将模型权重从 FP16 降到 INT8 或 INT4（如 W8A8、W4A16），直接减少模型大小和权重加载所需显存。这是部署大模型最常见的手段之一。
- KV Cache 量化：将运行时缓存的 K/V 值从 FP16 降到 FP8 或 INT8，减少每个请求的显存占用，从而提高并发数。

量化的代价是可能影响模型质量或数值稳定性，因此实际系统需要在精度和效率之间做 trade-off。

### Sliding Window Attention

Sliding Window Attention 只让当前 token 关注最近一段窗口内的 token。它能限制 KV Cache 增长，但会牺牲对远距离上下文的直接访问。

## 6. Prefill、Decode 与调度术语

### Prefill

Prefill 是处理输入 prompt 的阶段。模型会一次性处理输入序列，把每一层、每个 token 的 K/V 写入 KV Cache。

Prefill 的关键指标是 TTFT（Time To First Token），即用户多久看到第一个输出 token。prompt 越长，prefill 通常越慢。

### Decode

Decode 是逐 token 生成输出的阶段。每一步 decode 会读取已有 KV Cache，计算下一个 token，然后把新 token 的 K/V 追加到 cache。

Decode 的关键指标是 TPOT（Time Per Output Token）或 ITL（Inter-Token Latency），即后续 token 之间的间隔。

### TTFT / Time To First Token

TTFT 是首 token 延迟。它包括请求排队、tokenization、prefill、调度等待、采样和第一段输出返回的时间。

用户体感上，TTFT 决定"系统有没有反应"。

### TPOT / Time Per Output Token

TPOT 是每个输出 token 的平均生成时间。它主要反映 decode 阶段速度。

用户体感上，TPOT 决定"回答流出来得快不快"。

### Batching

Batching 是把多个请求合在一起跑，提高 GPU 利用率。GPU 擅长大规模并行计算，单个请求往往无法把 GPU 打满。

朴素 batching 的问题是：batch 里的请求长度不同，短请求要等长请求，后续请求也要等整个 batch 结束。

### Continuous Batching

Continuous batching 是连续批处理。它不会等整个 batch 全部结束，请求生成完 EOS 后，立刻把新请求补进来。

它能提高 GPU 利用率，也能减少请求排队时间，是现代 LLM serving 的关键调度策略。

### Chunked Prefill

Chunked prefill 是把长 prompt 的 prefill 拆成多个小块执行。这样可以避免一个超长输入长时间占住 GPU，阻塞正在 decode 的请求。

可以类比操作系统调度：长任务要切片，避免短任务一直等。

### PD Disaggregation

PD disaggregation 是 Prefill-Decode 分离。它把 prefill 和 decode 放到不同 GPU 或不同节点上，分别优化。

原因是 prefill 和 decode 的资源特征不同：

- Prefill 更偏大矩阵计算，受 prompt 长度影响。
- Decode 每步只生成一个 token，更容易被 KV Cache 读取、显存带宽、kernel launch 开销限制。

分离之后的挑战是 KV Cache 需要从 prefill 侧传到 decode 侧。

### CUDA Graph

CUDA Graph 是 NVIDIA CUDA 的执行图捕获与重放机制。对于形状稳定、反复执行的小计算，它可以减少 CPU 发起 GPU kernel 的开销。

Decode 阶段每步都很小、重复很多次，所以常被拿来和 CUDA Graph 一起优化。

### Speculative Decoding

Speculative decoding 是推测解码。核心思路是用一个小而快的 draft model 先快速生成多个候选 token，再用大模型一次性验证这些候选。如果验证通过，就一次接受多个 token；如果不通过，则回退到大模型的结果。

它的关键优势是：在不损失输出质量的前提下加速 decode，因为验证步骤可以并行处理多个 token。这对降低 TPOT 有显著作用，是目前推理优化的热门方向之一。

## 7. 并行化术语

### Tensor Parallelism / TP

Tensor parallelism 是张量并行，把同一层里的大矩阵切到多个 GPU 上计算。它常用于单张 GPU 放不下模型权重时。

代价是 GPU 之间需要频繁通信，尤其是每层中的 all-reduce。

### Pipeline Parallelism / PP

Pipeline parallelism 是流水线并行，把不同层放到不同 GPU 上。一个 micro-batch 经过前几层后，传给后面的 GPU。

它在训练中很常见；在普通 chatbot inference 中，如果模型能用 tensor parallelism 放下，pipeline parallelism 未必是首选。

### MoE / Mixture of Experts

MoE（Mixture of Experts）是一种稀疏激活的模型架构。它把 FFN 层替换为多个并行的 expert 子网络，每个 token 只经过其中一部分 expert（由 router / gating network 决定）。

MoE 的好处是：模型总参数量可以很大（如 Mixtral 8x7B 总参数约 47B），但每个 token 实际激活的参数量远小于总量（如只激活 2 个 expert），因此推理 FLOPs 可控。代价是模型权重占用的显存仍然很大，且 expert 间负载可能不均衡。

### Expert Parallelism / EP

Expert parallelism 是 MoE 模型常用的并行方式。EP 会把不同 expert 分布到不同 GPU 上，每个 GPU 只加载一部分 expert 的权重。

挑战是负载不均：热门 expert 可能过载，冷门 expert 可能空闲。token 路由到不在本 GPU 上的 expert 时还需要跨 GPU 通信。

### Context Parallelism / Sequence Parallelism

Context parallelism 或 sequence parallelism 是把长序列维度切分到多个 GPU 上。它适合超长上下文 prefill，因为 attention 的序列长度很大。

在实际系统中，这通常用于超长上下文的推理优化场景。

### All-Reduce

All-reduce 是分布式计算里的集合通信操作。多个 GPU 各自算出一部分结果后，通过 all-reduce 汇总成一致结果。

Tensor parallelism 依赖 all-reduce，因此网络带宽和延迟会直接影响推理速度。

## 8. 硬件与网络术语

### GPU

GPU 是大模型推理的主要计算设备。推理服务的成本、吞吐、延迟通常都围绕 GPU 展开。

### VRAM / HBM

VRAM 是 GPU 显存，HBM 是高带宽显存。模型权重、KV Cache、中间激活、通信 buffer 都要占用显存。

KV Cache 的关键点是：它随着活跃请求数量和 token 数增长，不像模型权重那样加载一次就固定不变。

### A100 / H100 / B100

A100、H100、B100 是 NVIDIA 数据中心 GPU 代际。新一代 GPU 通常有更高算力、更大带宽、更好的低精度计算支持。

常见的估算基准是 A100 80GB：例如 Llama 2-7B 在 FP16 下模型权重约 14GB，剩余 66GB 显存可分配给 KV Cache，决定了最大并发请求数。

### NVLink

NVLink 是 NVIDIA GPU 之间的高速互连。多 GPU tensor parallelism 很依赖 NVLink，因为模型每层都可能需要跨 GPU 通信。

### InfiniBand

InfiniBand 是高性能网络，常用于跨机器 GPU 集群。它支持高吞吐、低延迟通信，适合大规模训练和推理集群。

### RoCEv2 / RDMA

RoCEv2 是在以太网上承载 RDMA 的技术。RDMA 允许一台机器直接读写另一台机器内存，减少 CPU 参与。

在 PD disaggregation 或跨节点 KV Cache 传输里，RDMA 相关网络能力会影响整体延迟。

### Kernel Launch

Kernel launch 是 CPU 向 GPU 发起一次计算任务的动作。对于 decode 这种小步重复计算，kernel launch 开销会变得明显。

这也是 CUDA Graph 能帮助 decode 的原因之一。
