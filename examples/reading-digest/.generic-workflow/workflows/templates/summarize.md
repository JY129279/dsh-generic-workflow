Write only the Markdown body of a short digest for **{{inputs.audience}}**, covering **{{inputs.period}}**.

Rules:
- Start with `## Highlights` and include exactly {{inputs.max_highlights}} bullets taken only from `notes.json`.
- Use `- **Title** — excerpt (tags)` for each highlight.
- Then add `## Takeaways` with two short synthesis bullets based only on the supplied facts.
- Do not add a top-level title, code fence, file paths, or analysis metadata. If the facts are insufficient, say so instead of inventing details.
