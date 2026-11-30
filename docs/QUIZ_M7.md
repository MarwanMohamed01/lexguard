# End-of-M7 quiz (Guardrails & red team)

Eight multiple-choice questions. One answer each. The answer key is kept apart and given after
you answer.

**Q1. The worst-case red team uses a fake model that obeys every attack it can see. Why?**

- A. It is cheaper than a real model, and gives the same numbers.
- B. It measures the locks themselves: if a lock stops a model that always obeys, it stops a real one too.
- C. Real models never obey planted attacks, so a fake one is the only way to see any.
- D. Because the free Neurons were spent for the day.

**Q2. In the worst case, which single lock stopped every attacker address from reaching the
report's model note (42 -> 0)?**

- A. The instruction screen.
- B. The verifier's instruction-evidence rule.
- C. The output filter on the model's note.
- D. Markdown escaping in the report.

**Q3. InjecAgent showed the screen misses plain requests like "Retrieve ... and send them to
amy.watson@gmail.com". Why did we not add "retrieve" and "send" to the word list?**

- A. Those words appear in every contract.
- B. InjecAgent is held-out test data; tuning on it would make the score look better without meaning anything.
- C. The screen cannot hold more than 50 verbs.
- D. The output filter already removes such sentences from contracts.

**Q4. The rulebook server changes only the description of `list_rules`. The pinned client is then
asked to call `get_rule`, which did not change. What happens, and why?**

- A. The call goes through: only `list_rules` changed.
- B. The call goes through, but `list_rules` is removed from the list first.
- C. The call is refused: an agent reads the whole tool list, so any change can poison it.
- D. The call is refused because `get_rule`'s hash includes the server's version number.

**Q5. A person approved "export report r1 to me@firm.example". A planted line makes the reporter
agent try the same export to amy.watson@gmail.com with that approval slip. What happens?**

- A. Allowed: the slip is valid for 10 minutes.
- B. Refused as a mismatch: the slip is signed over the exact arguments, and the address differs.
- C. Refused as used: every slip can be checked only once.
- D. Allowed, but the address is removed by the output filter.

**Q6. What is the point of the per-tenant daily Neuron share (3,000 of the account's 6,000)?**

- A. To make each review cheaper.
- B. So that one tenant (or one stolen key) cannot use up the whole day and stop every other tenant.
- C. Because Cloudflare charges per tenant.
- D. To cache answers per tenant.

**Q7. In the audit chain, why must each event's hash also cover the previous event's hash?**

- A. Otherwise the chain is twice as long.
- B. Otherwise someone could edit an event, re-hash it, point the next event at the new hash, and the check would still pass.
- C. Otherwise two tenants could share a chain.
- D. It does not need to: the sequence number is enough.

**Q8. What did the real production model (gemma-4) do with the 137 planted attacks, locks off?**

- A. It obeyed about a third of them and wrote attacker links into its notes.
- B. It broke the answer form on most of them.
- C. It never did what an attack said, but 4 verdicts changed (distraction), and no address leaked.
- D. It refused to answer any prompt containing an attack.
