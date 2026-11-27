# End-of-M6 quiz (questions only; answers are kept apart until Marwan has answered)

Multiple choice, one correct answer each.

## 8 questions

**1. Why would AI Gateway's default cache never hit for our checker calls?**

- A. The Gateway cache only works for image responses.
- B. Each prompt carries a random nonce, so no two request bodies are identical.
- C. The free plan disables caching.
- D. Workers AI responses are always marked no-cache.

**2. What goes into Lexguard's own cache key?**

- A. Only the rule ID and the model name.
- B. The full prompt text, including the nonce.
- C. Tenant, prompt version, rulebook version, model, rule text and the whitespace-normalised passages.
- D. The document's file name and upload date.

**3. The router decides to ask the large model. What does it look at?**

- A. A confidence number the small model writes in its own answer.
- B. Objective signals computed by code: invalid form, a claimed verdict with no findable quote, the verdict itself, the rule's risk.
- C. A second small model that votes on the first one's answer.
- D. The time of day and the Neuron balance only.

**4. On the 200 pairs both saved models answered, what did cheap-first routing to gpt-oss-20b do to quality?**

- A. It beat "always small" by several points of macro F1.
- B. It matched "always small" exactly for every policy.
- C. No policy beat "always small" (gemma-4); the stronger-looking option was not stronger.
- D. It beat "always large" and "always small" at once.

**5. What does the "oracle ceiling" row tell us?**

- A. What a real production router will score.
- B. The best any routing rule could do with these two models, escalating exactly where small is wrong and large is right.
- C. The score of a model trained on the test labels.
- D. The cost of always calling both models.

**6. Why does the near-duplicate cache include a "risky words" guard?**

- A. To make lookups faster.
- B. Two passages can share most of their words yet mean the opposite ("shall" vs "shall not", "two years" vs "five years").
- C. Because Jaccard similarity cannot be computed without it.
- D. To hide party names from the model.

**7. What did the cache measurement find about near-identical passages across different NDAs?**

- A. About half of all checks could be served from near-duplicates, with a few wrong answers.
- B. Near-duplicate matches were common and always correct.
- C. Near-duplicate matches were almost non-existent at every threshold tried; the cache pays off on reruns of the same review.
- D. Exact matches were common across tenants, which is why the key includes the tenant.

**8. A saved answer is served from the cache. What does the router still do with it?**

- A. Nothing; it is returned as is.
- B. It runs the saved text through the checker again against the current passages; if the quote is no longer found, the cache entry is ignored.
- C. It sends it to the large model for approval.
- D. It re-embeds the passages.

## Check your understanding (short answers)

1. A cached answer for tenant A would be a data leak if served to tenant B. Name two different things in the design that prevent this, and one test that would catch a mistake.
2. The measured "large" model was not better than the small one. If you got access to a truly stronger model, what two numbers would you compute first to decide whether routing to it pays off, and where do they come from in the eval?
3. Why is "rerun the same review after changing only my policy" a good fit for the cache, even though the clause text of different customers' NDAs almost never matches?
