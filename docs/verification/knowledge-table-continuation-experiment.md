# A table's rate and its continuation: retrieval versus ranking

This synthetic experiment addresses [#1076](https://github.com/hpoenixf/fundlix/issues/1076). Run it without keys, a model, a database or an external data source:

```sh
node --test test/knowledge-table-continuation.test.mjs
```

Both editions are deliberately admitted **synthetic** source documents, not real fund disclosures. The requested version is `fee-2027@2027`. The frozen current edition contains an invented annual rate (`0.30% [A]`, p1), eligibility/exclusion (`Only new subscriptions qualify; existing holdings excluded`, p2), and an independent redemption-rate row (`0.05%; all holdings`, p3). The older edition has a different annual rate (`0.25%`, p1) and identical footnote text (p2). In the missing-footnote case, current p2 is physically present but contains only a blank-page marker. The old footnote cannot replace it. The test emits each required literal and original page ID.

The three paths are deliberately **not** three product configurations:

1. **Page baseline**: use `admitted-bm25-pages@2`, existing BM25, candidate cap 4, internal source allowance 64,000 bytes (nonbinding for this corpus).
2. **Table groups**: use the exact same BM25 and caps on index-only synthetic groups `[p1,p2]` and `[p3]` from the frozen structural boundaries (older edition has only `[p1,p2]`). Surrogate index IDs are never accepted as citations: map each hit back to its original admitted document, edition, physical page, original text and SHA-256. Grouping naturally changes BM25 corpus statistics and matched unit count; this comparison tests the candidate representation, rather than claiming identical scores.
3. **Same-pool rerank**: freeze the actual page candidates from path 1. Stable-partition by the edition explicitly requested by the synthetic user, preserving the original order within each edition. The function does not receive answer labels, does not retrieve again and cannot add a candidate. The sorted-ID, score and original-page SHA-256 fingerprint must be identical before and after reordering.

All three paths flatten to original pages in candidate order. The same downstream budget is **130 UTF-8 bytes** including one LF byte between pages, stopping before the next whole page would exceed the cap. No page is partially displayed or relabelled. This deliberately tiny budget isolates a failure mode; it is not Fundlix's product budget, an LLM token limit or a measured physical I/O cost.

## Measured outcomes

`candidate → final` indicates whether **all** labelled literals from the exact original edition and page exist before the final byte cut and in the final readable text. The number in parentheses is consumed UTF-8 bytes.

| Frozen question/query                                  | Page baseline   | Table groups    | Same page pool, reranked |
| ------------------------------------------------------ | --------------- | --------------- | ------------------------ |
| Single-page: redemption fee                            | yes → yes (123) | yes → yes (123) | yes → yes (127)          |
| Cross-page: current annual fee plan alpha              | no → no (125)   | yes → yes (128) | no → no (127)            |
| Ranking-sensitive: annual fee new subscriptions        | yes → no (127)  | yes → no (124)  | yes → yes (128)          |
| Missing current footnote: annual fee new subscriptions | no → no (124)   | no → no (124)   | no → no (127)            |

In these fixtures each final path reads two whole original pages. Grouping increases the candidate original-page count versus the page baseline by 2, 2, 1 and 1 respectively. In the cross-page case it reads one page not present in the original page candidate pool (the current continuation). Other grouped final paths read no additional pages outside that pool. The command emits ordered candidate IDs, ordered final page IDs, pool fingerprints, byte consumption, extra candidate/read-page counts and the cut flag, so these counts can be checked rather than inferred from a score.

The key counterexamples are deliberate. In the cross-page query, the continuation's own terms do not match, so rearranging the returned pages cannot recover it. In the ranking-sensitive case, the relevant current pair **already exists** in the page pool, but two editions' footnotes occupy the final budget; deterministic reordering makes the requested pair visible without adding evidence. The structure-only result here still ranks the old table first. In the missing-footnote case, even a verbatim older-edition note and the current rate do not establish the current edition's eligibility. An incomplete result must remain unknown.

This is a controlled reader-facing demonstration of retrieval coverage, ordering, evidence identity and budget loss; it does not benchmark semantic reranking, production PDF table detection, embedding quality, model answers, actual financial fees, latency, or authorize a default chunking or retrieval-policy change. The synthetic groups are supplied by the fixture rather than inferred by a parser.
