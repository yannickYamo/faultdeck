# Release decision · Refund execution

**Keep autonomous payments disabled. Advance the charge-scoped design to a shadow pilot.**

The baseline lost six cases to duplicate payouts. Guidance recovered the two uncertain-status cases, the lost response after payment and the restart. Duplicate delivery, a competing worker, an operator payment and revoked eligibility still failed. Enforced execution recovered those four in the simulation.

Reject the order-wide patch. In case second, charge one has already been paid. At step two the patch suppresses a valid $1,200 refund on charge two. The correct identity here is tenant plus immutable charge plus full-refund intent. Partial refunds would need a separate design.

At an assumed $8 per review the enforced path routes three cases for $24, compared with $128 to review every request. This measures review effort for the fixtures only. The baseline misses two mandatory reviews. Its lower review spend would be misleading.

## Pilot contract

- Support operations verifies eligibility, routing and unresolved customer obligations against representative sandbox cases.
- Platform engineering checks the real provider's replay window, atomic write controls, recovery across process death and behavior with concurrent workers.
- Product owns expansion. Hold on any duplicate, unauthorized payout, missed mandatory review or new lost success. Review new incident classes before expanding the eligible cohort.

The results cover one synthetic full-refund workflow. No production adoption, loss rate or model reliability is inferred.

## Model evidence · hold autonomous payments

The original 16/16 result describes the scripted control. Under constrained local inference, the per-charge policy passed 10/32 Llama runs and 16/32 Qwen runs. Qwen passed 13/16 with one action menu and 3/16 when its order and letter assignments reversed. Both models avoided duplicate and prohibited writes under enforcement, but only half the planned payment timeouts actually fired. See [full results](RESULTS.md).

Do not select the order-wide block just because Llama scored higher on this suite. It still blocks the second eligible charge in the scripted regression. Do not route every open-charge stop to review either. The post-hoc Llama replay added 14 reviews, fixed one outcome and lost three. The next trial should check the latest charge state and separately test which premature stops truly require review.

Before expanding beyond the simulator, test with representative requests, independently labeled by support operations, and measure confirmed settlement, erroneous denials, unneeded handoffs and handling time. No customer usage was observed.
