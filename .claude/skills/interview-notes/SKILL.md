---
name: interview-notes
description: Turn pasted system design or AI/ML interview notes (Chinese or English, often with an Excalidraw screenshot) into a polished Chinese study note in this repo, short and picture-first, with corrected facts, small coloured diagrams and interview-ready answers, then push it. Use whenever the user pastes raw notes, says "next", "continue", "继续" or "XX 详解", shares a design screenshot, or asks to add to, clarify, shorten (精简), highlight or redraw an existing note.
---

# Interview notes

The user pastes raw notes. They want them **understood, corrected and made easy to
say out loud in an interview**, not reformatted. Do the whole job in one go: note,
diagram, links, push, short report. Ask only if the target or the request is truly unclear.

## The required style: pictures first, few words

The user finds long notes tiring. This applies to **every** note, overview and deep dive, and
wins over any other rule here. Use `11-AIML System Design/Multi-Agent/Orchestration.md` (deep
dive) and `Trip Planner Agent.md` beside it (design case) as the models.

- **Under 200 visible lines** (folded text does not count), however long the pasted text is.
- **One small coloured Excalidraw picture per key idea**, then 2 to 4 short bullets. When
  comparing patterns or options, give each its own picture, then one line each for **优点**,
  **缺点** and where this case uses it. Do not put them in one wide table.
- **Redraw the user's plain-text flow charts** (`User -> Router -> Agent`, `├──` trees) as
  Excalidraw. Never replace a flow chart with a table or a paragraph.
- **Tables**: at most 3 columns, a few words per cell.
- **Fold reference material** in `<details>` at the end or after its section: prompts, JSON,
  model lists, capacity estimates, questions to ask the interviewer.
- Say each point once. Cut side remarks that would not help in an interview.

If an older note is long, do not rewrite it unasked. Offer to, or do it when the user says so.

## Workflow

1. **Place it.** Find the case folder the topic belongs to and read its overview note
   and the sections this topic touches. "Next" / "继续" means the same folder as the last note.
   A new case gets its own folder.
2. **Review the content critically** (see below). List what is wrong, contradictory or missing
   before writing.
3. **Verify.** Look up every paper, product limit or API you cite. Recompute every number,
   including sums and percentages. Try the design on edge cases, e.g. for a reward table,
   compute what a lazy policy would score.
4. **Draw** the diagrams that help (see Diagrams). View the PNG before using it.
5. **Write** the note (see Structure), then count the visible lines and cut if it is over.
6. **Connect it.** Add it to the overview's `专题笔记` list, link back, and fix any
   sentence or number in sibling notes that now disagrees.
7. **Commit and push** as `CLAUDE.md` says, then run the link check:
   `python3 .claude/skills/interview-notes/scripts/check_links.py "<path/to/note.md>" ...`
8. **Report** (see Report).

## Review the content

Consider every point in the source. Keep the ones that help an interview answer, fold
reference material, and say in the report what you dropped. Look for:

- **Contradictions** with the other notes, or within the pasted text.
- **Claims stated too strongly**, such as "X is always better". Soften them, or say what decides it.
- **Names that collide**, e.g. two methods both called RAFT.
- **Missing failure modes**: what breaks, how you would notice, what you would do.
- **Numbers without a basis.** Keep useful ones, labelled 估算, 示意 or 假设.

Add only what helps an interview answer. Do not pad.

## Structure

Adapt this to the topic; short notes need less.

1. `# Title`, link back to the case overview, then **一句话概括**.
2. One small **running example**, reused in every section. Mark invented ones 虚构.
3. `## 目录` with working anchors.
4. **Requirements first**, in every design case, before the diagram (see below).
5. Numbered sections. Lead with the point, then the reason. Use short
   bullets. Define a new term in one line, in a `>` quote, where it first appears.
6. `⭐` in the heading or `> [!IMPORTANT]` for the one or two ideas that matter most.
7. **面试速答**: the main questions with answers of about 30 seconds, written as speech.
   About 4 to 6 questions, 2 to 4 sentences each.

### Requirements in a design case

Every "design X" note states **Functional requirements** and **Non-functional requirements**
right after the question, before metrics, estimates and the architecture diagram. That is the
order the user presents in an interview. Add them even if the pasted notes leave them out.
A deep-dive note that belongs to a case links to its overview instead of repeating them.

- **Functional**: 4 to 7 things the user or system can do, as a numbered list, one line
  each. End with **Out of scope**.
- **Non-functional**: the dimensions that shape this design, each with a target, in a
  two-column table. Consider
  latency (with a percentile), scale, availability and fallback, freshness, consistency,
  privacy and safety, and cost. For AI cases, always include factuality or quality.
- Label numbers that the question did not give as 假设, and keep them consistent with the
  metrics, estimates and design in the rest of the note.
- Close with the main tension, e.g. more searches are more accurate but slower.

## Language

- Explain in **simple Chinese**: short sentences, everyday words.
- Keep **key terms in English**: hallucination rate, citation accuracy, guardrail, reward,
  test set, primary metric. Give a short Chinese gloss the first time if it is unfamiliar.
- Prefer a concrete example to an abstract definition.
- Separate questions that sound alike, e.g. "how do you design post-training?" and
  "how do you build the training data?".

## Diagrams

The style is Excalidraw, hand drawn, **coloured**, and simple enough to redraw on a
whiteboard, with one main flow from left to right. An idea picture has 3 to 7 boxes; the one
architecture picture has about 8 to 12.

- Redraw the user's screenshot in this style. Do not embed the screenshot.
- Labels are short, plain **English** (the font has no Chinese glyphs). At most 3 lines a box.
- Colours: `o` input/output/human, `b` model or service, `g` data or search, `y` the key idea,
  `r` checks, `v` review or feedback loop. Dashed arrows are optional or feedback paths.
- Mark a step done by code or an external system, e.g. `(tool call)`.

Write a spec in the scratchpad, using `examples/agent-rl-loop.js` as the model, then:

```bash
node .claude/skills/interview-notes/scripts/draw.js <spec.js> "<case folder>/images"
```

It writes `<name>.png` and an editable `<name>.excalidraw`, and exits with an error if a
label wraps or overflows. It cannot see crossing arrows or text on top of lines, so **open
the PNG and look**. In the note:

- Small picture: `<img src="images/x.png" alt="…" width="620">`, so it is not stretched.
- Architecture picture: full width, with a one-line 读图.
- Say once, at the end, that the editable `.excalidraw` files are in `images`.

## Report

Reply in the language of the user's latest message. Keep it short:

- Link to the note and the commit.
- The most important finding first, with the numbers if there are any.
- What you **changed** and why, what you **added**, what you **dropped**.
- What you checked, and what is still an estimate or unverified.

If the user asks a follow-up question, answer it directly and simply first. If the answer is
worth keeping, or they say it is useful, add it to the note.
