---
name: Global PAYG validity scope
description: Product target and carrier evidence boundary for plan edits
---
“I need the 10Gb global payg with 10 years validity not other plan. It should allow the edit the plan via api”

**Why:** The user clarified the intended product after the legacy 1 GB correction was identified. The requested duration is 315,360,000 elapsed seconds, not a documented maximum.

**How to apply:** Target only the 10 GB Global PAYG product. The carrier's public create-user-plan contract permits a custom duration only with a customizable parent plan ID; never assume a fixed plan ID qualifies or that a local edit changes a carrier entitlement.

“Use the same parent PLAN ID as the planID”

**Why:** The user specified the intended parent mapping for Global PAYG. This is not carrier verification.

**How to apply:** Derive `parentPlanId` from the same Global PAYG ID for custom validity, not from a second plan or the template UID.

“Focus on app side experience. And I will make sure oxio side is edited.”

**Why:** The owner took responsibility for the network-side validity change. The requested app term is independent of carrier maximum verification.

**How to apply:** Show 10 years for new 10 GB purchases, preserve older purchases and keep billing separate. Do not submit user-plan orders to edit the carrier catalog.
