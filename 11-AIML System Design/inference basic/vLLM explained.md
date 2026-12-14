# What Is vLLM? A Plain-English Guide to the Open-Source Engine

> Source: adapted from [TensorMesh — "What Is vLLM? A Plain-English Guide to the Open-Source Engine"](https://tensormesh.ai/learn/what-is-vllm/) (Matt Tanner). Wording below follows the article, with additional explanation where it helps.

Loading an open-weight model is enough to generate a response, but serving many users adds another problem: every request needs GPU memory while its answer is being generated. Requests arrive at different times, finish at different lengths, and compete for the same hardware.

**vLLM is an open-source inference engine that manages this work.** It schedules requests, allocates KV cache memory, and exposes models through an API. This guide explains how those pieces improve serving efficiency, how to run vLLM, and where cache reuse requires additional infrastructure.

## What is vLLM?

vLLM is an open-source inference engine for large language models. It runs open-weight models on your GPUs, batches incoming requests, manages the memory each needs, and serves results via an HTTP API that speaks the OpenAI protocol.

The project started in the Sky Computing Lab at UC Berkeley and reports more than 2,000 contributors.

## Why vLLM exists: the memory problem it solves

An LLM request runs in two phases:

- **Prefill** reads the whole prompt and computes the key and value tensors for every token in it.
- **Decode** then generates one token at a time, and each new token needs the keys and values of everything before it.

The engine stores that history rather than recomputing it. That retained attention state is the **KV cache**, stored in GPU memory for later decode steps.

That is the KV cache, and it is what fills your GPU. For an ordinary full-attention request that runs to completion, it grows token by token and stays live until the request finishes. Treat that as the default case, not a law: vLLM will preempt a request and recompute it later when cache space runs short, it honours a model's sliding window unless you disable it, and an offloading connector can move blocks off the device.

None of those exceptions change the arithmetic. **Concurrency is mostly a question of how efficiently that cache is stored**, and the two phases differ enough to read separately in prefill versus decode. vLLM's founding bet was that this is an allocation problem with a known solution from operating systems, worth borrowing at the memory-management layer rather than only inside the kernels.

### What is the KV cache? (with diagram)

During autoregressive generation, each new token only needs to compute **one new row of Q, K, V** — the historical K/V of previous tokens can be directly reused from the cache. The diagram below (single layer, single attention head, vector dimension = 4, one word = one token) contrasts the two cases using the running example of predicting the next token "a" after "She is eating":

![KV cache reuse — without vs with KV cache](images/kv-cache.png)

- **Without KV cache:** all 3 tokens ("She", "is", "eating") are fed in this round and all 3 rows of K, V and the full 3×3 attention matrix are recomputed — the first 2 rows are identical to last round, yet computed again.
- **With KV cache:** only the new token "eating" enters the model. "She" and "is" have their K, V already in the cache (green = reused), so only the "eating" row is newly computed (blue). The previous attention rows are no longer recomputed (dashed = not computed).

Key takeaways from the diagram:

1. **Reuse historical K/V** — the cache grows token-by-token; after processing "eating" there are 3 KV entries in total.
2. **Only compute the current row** — the attention weights of the current Q against all cached K's are still calculated each step.
3. **Sampling and KV writing are decoupled** — the newly output token "a" only gets its own K/V entry in the *next* round.

## How vLLM works

### PagedAttention: treating the KV cache like virtual memory

**PagedAttention** is vLLM's technique for efficient management of attention key and value memory. Instead of one contiguous slab per request, sized for the longest output that request might produce, vLLM splits the cache into **fixed-size blocks** and hands them out as needed — the way an operating system hands out pages of virtual memory.

> PagedAttention maps ordered logical KV blocks to physical blocks allocated as needed, reducing the need for large contiguous reservations. *(Concept adapted from Kwon et al., SOSP 2023 — the original PagedAttention paper.)*

### Continuous batching: keeping the GPU busy

A fixed batch is only as fast as its slowest member. **Continuous batching** schedules at the granularity of a single decoding step, so a finished sequence leaves the batch and a queued one joins without the rest stalling. NVIDIA uses the terms *in-flight batching*, *continuous batching*, and *iteration-level batching* for this same technique.

**Chunked prefill** breaks long prompts into smaller pieces and batches those pieces with decode requests, helping balance throughput and latency. vLLM V1 enables it by default when supported.

### Prefix caching: reusing work across requests

**Prefix caching** is where the KV cache stops being per-request scratch space and becomes reusable state. If two requests share an opening — a system prompt, a tool schema, a document — the blocks for that span go straight to the second request. Reusing an identical prefix avoids repeated prefill without changing model outputs.

There is a limit hiding in it. A cache hit "touches" the block, raising its reference count and pulling it out of the free queue. Those blocks still occupy capacity, and reclaiming it means an LRU eviction that destroys the entry. **A hit saves you the prefill compute; it does not give you the memory back.** That distinction is why the KV cache is better understood as memory than as a performance trick.

## Getting started with vLLM

### Installing

vLLM is a Python library with pre-compiled C++ and CUDA binaries:

```bash
uv pip install vllm --torch-backend=auto
```

Documented requirements for NVIDIA GPUs: Linux, Python 3.10–3.13, and compute capability 7.5 or higher (T4, RTX20xx, A100, L4, H100, B200, ...). Windows is not supported natively.

### Serving with the OpenAI-compatible API

One command puts a model behind an HTTP server:

```bash
vllm serve Qwen/Qwen2.5-1.5B-Instruct
```

That binds to `http://localhost:8000` (`--host` and `--port` move it) and implements the OpenAI API protocol, so existing clients mostly work by pointing at the local base URL. Compatibility still varies by endpoint: vLLM does not support `suffix` on `/v1/completions` and ignores `user` on `/v1/chat/completions`.

A vLLM server currently hosts **one model at a time** — three models mean three processes, three ports, and three sets of GPU memory.

### Offline batched inference

For a fixed set of prompts, offline inference avoids the need for a server:

```python
from vllm import LLM, SamplingParams

prompts = [
    "Hello, my name is",
    "The president of the United States is",
    "The capital of France is",
    "The future of AI is",
]
sampling_params = SamplingParams(temperature=0.8, top_p=0.95)

llm = LLM(model="facebook/opt-125m")
outputs = llm.generate(prompts, sampling_params)
```

`llm.generate` queues the prompts and returns a list of `RequestOutput` objects. It does not apply the model's chat template automatically — apply it yourself for instruct/chat models, or use `llm.chat`.

## What you can run on vLLM: models and hardware

The catalog is wide: the project claims 200+ model architectures from HuggingFace, with separate install tabs for NVIDIA CUDA, AMD ROCm, Intel XPU, and Apple Silicon. Blackwell parts need CUDA 12.8 or later.

vLLM recommends one GPU when the model fits, **tensor parallelism** when it needs multiple GPUs within a node, and additional parallelism across nodes when necessary.

### vLLM-Omni

**vLLM-Omni** is a *separate project* in the vLLM organization — not a mode enabled by `pip install vllm`. It extends serving to text, image, audio, video, and action data (including diffusion transformers and multimodal outputs). It reuses vLLM's KV cache management and provides its own OpenAI-compatible server. Evaluate it as its own project.

## Performance and the KV cache connection

Paging, continuous batching, and prefix caching are on by default. One lever is not: **Disaggregated prefill** splits the prefill and decode phases across instances so you can tune time-to-first-token and inter-token latency independently — it is experimental, and vLLM describes it as a latency-control feature, not a raw-throughput optimization.

The built-in prefix cache is limited to one replica's memory and can be evicted under LRU pressure. With several independent replicas behind a load balancer, a request can only reuse the local cache of the replica it reaches — another replica may already hold the same context, but a local miss still requires prefill.

**KV connectors** can extend reuse beyond a single replica (e.g. an LMCache standalone server holding KV state shared by one or more instances). For workloads built on repetition — agent loops replaying tool definitions, RAG pipelines rereading documents, multi-turn sessions carrying the same history — that gap is not a rounding error; it is the hidden cost of serving open-weight models without context reuse.

## Conclusion

vLLM is one idea applied consistently: **treat GPU memory as the scarce resource and manage it properly.** PagedAttention makes the cache dense, continuous batching and chunked prefill keep the device fed, and prefix caching stops the engine recomputing work it already did.

The built-in cache is scoped to the engine process — everything beyond one replica is a connector you choose, wire up, and operate. If your traffic repeats itself, measure your prefix cache hit rate before buying another GPU.

## Frequently asked questions

1. **What is vLLM used for?** Serving open-weight large language models in production, and running offline batch jobs against them. It handles GPU memory, batching, and scheduling, then exposes an HTTP API your application calls.
2. **Is vLLM open source?** Yes — developed in the open at github.com/vllm-project/vllm; it began at UC Berkeley's Sky Computing Lab.
3. **What does PagedAttention mean?** vLLM's approach to managing attention key and value memory: the KV cache is split into fixed-size blocks allocated on demand rather than reserved as one contiguous region per request — the same idea as paged virtual memory. The 2023 SOSP paper (Kwon et al.) is the authoritative description.
4. **What is vLLM-Omni?** A separate project in the vLLM organization that extends inference and serving to text, image, audio, video, and action data.
