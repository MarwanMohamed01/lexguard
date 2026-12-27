<!-- The live service's own report (2026-12-27, D76) on the 247-page demo document of scripts/long-doc.mjs, built from public CUAD (CC BY 4.0, The Atticus Project) and ContractNLI (CC BY 4.0, Hitachi America, Ltd.) texts. Not legal advice. -->

# Lexguard review: a2a\-document

Generated 2026\-12\-27T15:00:27\.784Z (report/1; review @cf/google/gemma\-4\-26b\-a4b\-it/check/1/verify\-1).
Rulebooks: Regulation \(EU\) 2016/679 \(General Data Protection Regulation\), OJ L 119, 4\.5\.2016, p\. 1\-88; ContractNLI hypotheses as an NDA playbook \(17 rules\).

> Not legal advice. Every contract quote below was checked character by character against
> the stored contract. Suggested wording is the rulebook's own text, not generated from the
> contract, and must be adapted and reviewed.

## Summary

| Status | Rules |
| --- | --- |
| ❌ Breaks | 2 |
| ⚠️ Not addressed | 0 |
| ✅ Meets | 2 |
| Claims rejected by the verifier | 0 |

## Findings

### ❌ Breaks: NDA playbook rule 1 (Explicit identification)

**Rule:** All Confidential Information shall be expressly identified by the Disclosing Party\.

**Contract (characters 267132-267605), verified word for word:**

> The term "Confidential Information" means all non\-public or confidential information or material in tangible form that one Party discloses to the other Party hereunder, or proprietary or confidential information disclosed in non\-tangible form that a Disclosing Party identifies to the Receiving Party as confidential information or that, from the nature of such information, the Receiving Party should reasonably know is the Confidential Information of the Disclosing Party

*Model note (written by the model, not verified):* The contract allows information to be treated as confidential if the receiving party should reasonably know it is confidential based on its nature, rather than requiring express identification\.

**Suggested change (template from the rulebook, adapt before use):**

Replace:

> The term "Confidential Information" means all non\-public or confidential information or material in tangible form that one Party discloses to the other Party hereunder, or proprietary or confidential information disclosed in non\-tangible form that a Disclosing Party identifies to the Receiving Party as confidential information or that, from the nature of such information, the Receiving Party should reasonably know is the Confidential Information of the Disclosing Party

With:

> All Confidential Information shall be expressly identified by the Disclosing Party\.

### ❌ Breaks: NDA playbook rule 2 (None\-inclusion of non\-technical information)

**Rule:** Confidential Information shall only include technical information\.

**Contract (characters 15799-15943), verified word for word:**

> which shall include, without limitation, all business, financial, technical and other information of a party marked or designated "confidential"

**Contract (characters 267607-267697), verified word for word:**

> including all technical and non\-technical information conveyed from one Party to the other

*Model note (written by the model, not verified):* The contract defines Confidential Information to include non\-technical information such as business and financial information, whereas the rule restricts it solely to technical information\.

**Suggested change (template from the rulebook, adapt before use):**

Replace:

> which shall include, without limitation, all business, financial, technical and other information of a party marked or designated "confidential"

With:

> Confidential Information shall only include technical information\.

### ✅ Meets: NDA playbook rule 3 (Inclusion of verbally conveyed information)

**Rule:** Confidential Information may include verbally conveyed information\.

**Contract (characters 16056-16226), verified word for word:**

> Confidential Information includes not only written or other tangible information, but also information transferred orally, visually, electronically or by any other means\.

*Model note (written by the model, not verified):* The contract explicitly states that Confidential Information includes information transferred orally\.

### ✅ Meets: NDA playbook rule 4 (Limited use)

**Rule:** Receiving Party shall not use any Confidential Information for any purpose other than the purposes stated in Agreement\.

**Contract (characters 16668-16825), verified word for word:**

> that it will not disclose to any third party or use any Confidential Information disclosed to it by the other except as expressly permitted in this Agreement

*Model note (written by the model, not verified):* The contract restricts the use of Confidential Information to only those uses expressly permitted in the Agreement\.


Audit log when this report was made: event 9, SHA-256 4f824a3d6e3ea58b12102dc372407ec69f155c0411b1e171d1520450ff00348e. Keep this line: it proves the log up to that event was not rewritten later.
