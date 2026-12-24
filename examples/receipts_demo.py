"""Run the real Receipts code gate against saved pages. Never fetch URLs or send claims."""

import json
import sys
from pathlib import Path

from faultdeck import check, observe, span
from receipts import Claim, Ledger, check_claim

root = Path(sys.argv[1] if len(sys.argv) > 1 else "../receipts/bench")
live = root / "live/run3"
traces = root / "traces"
ledger = Ledger.load(live / "ledger.json")
facts = json.loads((live / "card.json").read_text())["facts"]
shipped = json.loads((traces / "verdicts_shipped.json").read_text())["verdicts"]


def labels(name):
    rows = [json.loads(x) for x in (traces / name).read_text().splitlines() if x.strip()]
    return {r["id"]: r["quote_states"] for r in rows}


a, b = labels("labels_A.jsonl"), labels("labels_B.jsonl")


def evaluate(fact):
    key = fact["id"]
    with span("check_claim"):
        claim = Claim(key, fact["text"], fact["quote"], fact["evidence_id"], fact["subject"])
        verdict = check_claim(claim, ledger)
    # The code-only gate is deliberately narrower. Do not treat a reader cut as a code bug.
    check(
        "shipped never adds a code rejection",
        not shipped[key]["kept"] or verdict.supported,
    )
    if a[key] == b[key]:
        check("shipped matches agreed quote label", shipped[key]["kept"] == a[key])
    return verdict.supported


def main():
    out = Path(".faultdeck/receipts.jsonl")
    if out.exists():
        raise FileExistsError("Choose a clean output directory before recording a fresh batch")
    kept = 0
    for fact in facts:
        instrumented = observe(
            "receipts", file=out, version="code-and-recorded-reader", case_id=fact["id"]
        )(evaluate)
        kept += instrumented(fact)
    print(
        len(facts),
        "claims,",
        kept,
        "passed the current code gate,",
        sum(a[k] == b[k] for k in a),
        "agreed quote labels",
    )


if __name__ == "__main__":
    main()
