# **Design an Online Inference System for a Large Language Model**



## **Problem**

Design an online inference service for a trained large language model (LLM). Clients submit text and receive a streamed response.



The service is streaming answers to several short questions when a few new requests arrive with long conversation histories. How would you start answering the new requests quickly without introducing noticeable pauses in the ongoing responses?



State your assumptions about model size and traffic. Define a metric and a target for each kind of delay. Then sketch the path of a request from arrival to completion. With a fixed number of GPUs, how would you maximize completed requests per second while meeting both targets? You may choose the model, API protocol, and inference framework.



## **Discussion Topics and Follow-up Questions**



### **1. Service API**

- **Text input and streaming output** — How do clients submit text and generation parameters, receive chunks of text, and cancel generation? How does the service stop computation and release resources if a client disconnects?

- **Extensions** — If clients also stream their input, how does the service decide which parts it can process immediately? How would you adapt the API and processing pipeline to support image, speech, or video inputs and outputs?



### **2. Inference Runtime**

- **Continuous batching** — Prefill processes the input, and decode generates subsequent tokens one step at a time. How do new requests enter the batch and completed requests leave it at each iteration? When a long prompt arrives, how do you divide the compute budget between prefill and decode?

- **Prefill and decode disaggregation** — When would you assign the two stages to separate GPU pools? How would you size each pool and estimate the cost of transferring the attention key-value (KV) cache between them?

- **Cache reuse** — In a multi-turn conversation or a streaming input, which parts of the KV cache can you reuse? What must you recompute if the user edits an earlier message?

  - **Prefix caching** — When several requests share a system prompt, how do you identify and reuse the matching token prefix?
  - **Tree-structured caching** — When an agent explores multiple branches from the same history, how can a prefix tree reduce duplicate storage? Which entries can you free when one branch ends?
  - **Session-based caching** — If the service already knows the conversation history, how would you store and retrieve the cache by session? How would you check that it still matches the current input?

- **Cache placement** — When GPU memory runs low, which entries should stay on the GPU and which should move to host memory? How would you compare the time to reload an entry with the time to rerun prefill?

- **Monitoring and recovery** — Which metrics would you report to distinguish a long queue from a slow iteration or a hung process? When should an inference process terminate itself, and when should an external watchdog intervene and restart it? What happens to partially streamed responses?



### **3. Multi-GPU Parallelism**

Which of the following approaches would you use or combine if the model weights did not fit on one GPU? How would your design change if the weights fit but long contexts exhausted GPU memory?



- **Tensor parallelism (TP)** — How would you split a matrix multiplication within a layer across GPUs? Which steps require combining results across GPUs?

- **Sequence parallelism (SP)** — Which per-token operations can you partition along the sequence dimension? When combined with tensor parallelism, which intermediate tensors take up less memory per GPU?

- **Context parallelism (CP)** — When a long context spans several GPUs, how does each GPU compute attention for its segment? What data must the GPUs exchange?



### **4. Kernel and Collective Communication Optimizations**

How would you identify whether compute, GPU memory bandwidth, or communication between GPUs is the bottleneck? How would you measure the benefit of each optimization separately for prefill and decode?



- **FP8 quantization** — How would quantizing weights, activations, or the KV cache to 8-bit floating point (FP8) affect memory usage, inference speed, and output quality in each case?

- **Sparsity** — Why might inference run no faster even when many weights are zero? What conditions must the sparsity pattern, hardware, and kernels meet to deliver a speedup?

- **Kernel fusion** — In fused multi-head attention (FMHA), which intermediate results can you avoid writing back to GPU memory? How would you verify that fusion eased a memory bandwidth bottleneck?

- **Collective communication** — How would you implement `all_reduce` when every GPU needs the sum of all GPUs’ local results? Compare one-shot, two-shot, and tree-based implementations. How do message size, GPU count, and interconnect topology affect your choice?
