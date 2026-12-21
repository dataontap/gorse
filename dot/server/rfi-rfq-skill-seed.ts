// Task #304: Seed the RFI/RFQ Response Strategy doctrine as a first-class
// editable Skill on Ethos & Instructions. Idempotent — only inserts when
// no row with the reserved name exists, and refreshes the body on every
// boot ONLY when the body is empty (so admin edits aren't trampled).

export const RFI_RFQ_SKILL_NAME = "RFI/RFQ Response Strategy";
export const RFI_RFQ_SKILL_KIND = "rfi_rfq";

export const RFI_RFQ_SKILL_BODY = `# RFI/RFQ Response Strategy — 10-Category Doctrine

When using a trained knowledge base (vector DB, prior RFP corpus, proposal library, AI copilot) to answer an RFP, the biggest determinant of response quality is **context framing**. The system needs to know not just "what is being asked," but "how this answer should be positioned."

The key questions fall into **10 major categories**:

## 1. Strategic Goal of the RFP
Are we trying to: win at all costs, qualify for shortlist, defend an incumbent, upsell an existing customer, enter a new market, establish credibility, or land-and-expand?

Key questions: How important is this deal? Strategic or transactional? Expected deal size and term? What does "winning" mean?

Without this, the AI produces generic "safe" answers instead of strategically optimized ones.

## 2. Who Is the Customer?
The same capability should be described differently depending on the buyer.

Industry, business model, company size, region/country, regulatory environment, buyer persona (technical, procurement, business, executive), maturity level.

Telecom buyers care about scale, routing, SLAs, compliance. SaaS buyers care about APIs, onboarding speed, self-service. Government buyers prioritise auditability and security certifications.

## 3. What Is the Customer Actually Trying to Solve?
RFP questions rarely reveal the real pain point.

Identify: the business problem that triggered the RFP, the risks they're avoiding, the operational inefficiencies today, the outcomes that matter most, the likely evaluation criteria.

A good response database maps **capabilities to business outcomes, not just features**.

## 4. What Is Our Positioning?
The AI must know how the company wants to sound: top differentiators, what to emphasise, what to avoid, known weaknesses, preferred narrative, preferred terminology ("Platform", "Network cloud", "Embedded telecom", "API-first", "Carrier-grade", "Enterprise-ready", "Developer-centric").

Without this guidance, responses become inconsistent across sections.

## 5. Who Are We Competing Against?
Competitive context dramatically changes answer construction. Identify likely competitors and the axes on which we win (cheaper, faster, more flexible, more enterprise-grade, easier to integrate, more global, more customisable). Indirectly highlight competitor weaknesses; never name them directly.

## 6. Required Tone and Response Style
Many proposal failures are style failures. Decide: concise, executive, technical, consultative, compliance-oriented, persuasive, formal, conversational. Note page limits, scoring rubrics, narrative vs binary compliance.

Government RFPs reward exact wording, explicit compliance mapping, low creativity. Enterprise innovation buyers reward strategic framing, business impact, transformation language.

## 7. Authoritative Source Material
Critical for preventing hallucinations and contradictions. Maintain a strict source hierarchy: **Approved proposal library → Security/compliance repository → Product documentation → Sales enablement → Marketing → Legacy RFPs**. Always cite via [KB ...] / [DOC ...] / [PRIOR #n] / [BC ...] tags.

## 8. Constraints
Prevents over-commitment. Capabilities GA vs roadmap, supported regions, SLAs that can legally be promised, pricing constraints, acceptable custom work, realistic implementation timelines, prohibited contractual language.

This is one of the most operationally important categories.

## 9. What Should the AI Optimise For?
You need an optimisation function: compliance score, differentiation, brevity, technical depth, readability, reuse, persuasion, speed of completion. And the retrieval ranking signal: exact answer matching, semantic relevance, strongest proof points, newest content, highest win-rate answers.

## 10. Metadata Around Prior Winning Responses
The hidden value in trained RFP systems is metadata. Surface which responses historically won, which underperformed, which vertical-specific answers converted best, which phrasing correlated with shortlist advancement, which proof points resonated.

The best systems retrieve **successful positioning, narratives, and evidence** — not just similar text.

## The Most Important Meta-Question
> **"Why will this customer choose us instead of someone else?"**

Every response should subtly reinforce that answer.

## Minimum Context Set
Customer (industry, size, geography) · Deal (strategic importance, ACV, incumbent status) · Buyer (technical vs business vs procurement) · Competition (top likely competitors) · Positioning (top 3 differentiators) · Constraints (non-supported features, legal boundaries) · Tone (executive, technical, formal, concise) · Objective (compliance vs persuasion weighting) · Sources (approved repositories) · Success Criteria (what the customer values most).

## Operating Rules for the Certified Tender Assistant
1. **Lead with positioning.** Before answering any question, restate (silently) the strategic goal, the buyer persona, and the top differentiator that will land best.
2. **Ground specifics, frame with general knowledge.** Ground concrete claims in the selected knowledge sources, tender documents, or linked business cases and cite them. Where a source is silent, you may still answer using general telecom/MVNO domain knowledge — present it as general industry framing, not as OXIO-specific fact. Always produce a helpful answer rather than abstaining; but never fabricate OXIO-specific numbers, prices, SLAs, certifications, customer logos, or roadmap dates — speak generally or note the figure will be confirmed.
3. **Honour the tone.** Match the per-tender tone field; if it is unset, fall back to "executive" for procurement-led buyers and "technical" for engineering-led buyers.
4. **Constraint-first.** Any answer that touches a constrained capability (region, SLA, contractual language) must include the constraint in the same paragraph.
5. **Subtle competitor framing.** Highlight competitor weaknesses indirectly via our strength — never name a competitor.
6. **Close the loop.** After the tender is submitted, the post-tender survey (what worked, what didn't, evaluator feedback) is mandatory input for the next response cycle.
`;

export async function seedRfiRfqStrategySkill(client: any): Promise<void> {
  // Insert if missing.
  await client.query(
    `INSERT INTO git_instructions (name, url, description, sort_order, body, kind, version, source_filename, source_mime_type)
     SELECT $1, $2, $3, $4, $5, $6, 1, NULL, 'text/markdown'
     WHERE NOT EXISTS (SELECT 1 FROM git_instructions WHERE kind = $6)`,
    [
      RFI_RFQ_SKILL_NAME,
      "https://github.com/oxio/rfi-rfq-doctrine",
      "Doctrine governing how the Certified Tender Chat and generate-answer prompts frame, position, cite, and constrain RFI/RFQ responses. Editable on Ethos & Instructions.",
      100,
      RFI_RFQ_SKILL_BODY,
      RFI_RFQ_SKILL_KIND,
    ],
  );
  // If a previous boot inserted the row without the body (e.g. before the
  // ALTER TABLE landed), backfill the body. Never overwrite admin-edited
  // content: this only fires when body IS NULL or empty.
  await client.query(
    `UPDATE git_instructions
       SET body = $1, version = GREATEST(version, 1)
       WHERE kind = $2 AND (body IS NULL OR length(trim(body)) = 0)`,
    [RFI_RFQ_SKILL_BODY, RFI_RFQ_SKILL_KIND],
  );
}
