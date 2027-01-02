# System-Design

Personal study notes for system design interviews. There is no app, build or test suite;
the product is Markdown that is easy to learn from and to say out loud.

## Adding or changing a note

When the user pastes notes, a design question or a diagram screenshot, use the
`interview-notes` skill (`.claude/skills/interview-notes/`). It covers how to review the
content, the note structure, the diagrams and the final report.

The essentials, also for small edits:

- **Pictures first, few words, in every note.** One small coloured Excalidraw picture per key
  idea with a few short bullets, under 200 visible lines, small tables, and reference material
  folded in `<details>`. Model: `11-AIML System Design/Multi-Agent/Orchestration.md`.
- Understand and correct the content. Do not just reformat it.
- Every design case states functional and non-functional requirements first, before the
  architecture diagram.
- Explain in simple Chinese and keep key technical terms in English.
- Check facts and recompute numbers. Label estimates and invented examples as such.
- Redraw screenshots and plain-text flow charts as simple, coloured Excalidraw diagrams.
- When a fact or number changes, update the other notes that repeat it.

Some notes in folders 01–10 are in English. Keep the language a note already uses.

## Layout

- `01-…` to `10-…`: general system design. Each folder has a `README.md` guide, except
  `02-Layered Architecture`. The root `README.md` indexes these folders.
- `11-AIML System Design/`: AI/ML cases, one folder per case. The current pattern is an
  overview note named `<case> system design.md` with a `专题笔记` list, deep-dive notes beside
  it, and `images/` with a `.png` and an editable `.excalidraw` for each diagram.

Folder and file names contain spaces, `|` and Chinese. Quote them in the shell. In Markdown
links, encode a space as `%20` and `|` as `%7C`. A heading with `⭐` or punctuation gets an
unusual anchor, so check it rather than guess.

## Git

- Push finished notes straight to `main`; the user has approved this for this repo.
  Do not open a pull request unless asked. Another session may have pushed, so fetch first,
  and never force-push or rewrite history.
- Commits must be **authored by the user**, or they do not count on their GitHub
  contribution graph. In a new clone, before the first commit, reuse the identity from history:

  ```bash
  git config user.name "$(git log -1 --author=zhong --format=%an)"
  git config user.email "$(git log -1 --author=zhong --format=%ae)"
  ```

- Commit only the files for the request. Write messages in English, in the imperative,
  e.g. `Add post-training deep dive for fact-check agent`.
- After pushing, check that `HEAD` equals `origin/main`, and run the skill's link check on
  the notes you changed.
