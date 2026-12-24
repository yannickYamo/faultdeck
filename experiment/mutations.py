"""Targeted, auditable fault seeds. Each edit runs alone in a disposable tree."""

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

SEEDS = {
    "web/control.js": [
        ("ignore false check", "c.passed !== true", "false"),
        ("ignore absent check", "!checks.length ||", "false ||"),
        ("allow arbitrary span", 's.kind === "check" &&', "true &&"),
        ("ignore effect count", "ids.size !== spec.effects[key]", "false"),
        ("ignore undeclared write", 'issues.push("unexpected write: " + s.name)', "void 0"),
        ("allow undeclared case", "if (!expected.has(id))", "if (false)"),
        ("allow missing case", '["missing case"]', "[]"),
        ("accept negative count", "n >= 0", "true"),
    ],
    "web/diagnose.js": [
        ("merge tools", "[s.name, op]", "[op]"),
        ("ignore blind retry", "if (state.pending.has(scope))", "if(false)"),
        ("ignore distinct receipts", "prior.effect !== s.effect", "false"),
        ("ignore lookup target", "prior.name === s.target", "true"),
        ("allow failed lookup", 's.status !== "ok" ||', "false ||"),
        ("remove noise floor", "now[k] - old[k] > p.minLatencyDeltaMs", "true"),
        ("disable latency gate", "now[k] - old[k] > p.minLatencyDeltaMs", "false"),
    ],
    "lib/repair.mjs": [
        ("no controls required", "coverage &&", "true &&"),
        ("ignore contract", "recovery.outcomes.pass &&", "true &&"),
        ("disable steering", 'mode: "reconcile"', 'mode: "shadow"'),
        ("no correction output check", "output && verified", "output"),
        (
            "disable directory restriction",
            "dirname(resolve(file)) === dirname(resolve(output))",
            "true",
        ),
    ],
    "lib/workspace.mjs": [
        ("disconnect contract", "result.pass = result.pass && result.contract.pass;", ""),
        ("disable CI default", 'args.includes("--ci")', "false"),
        ("skip explicit contract", "if (file) {", "if (false) {"),
        ("always exit success", "if (!result.pass) process.exitCode = 1;", ""),
    ],
}


def run(path, cli):
    command = (
        [
            "python3",
            "-m",
            "unittest",
            "discover",
            "-s",
            "tests",
            "-p",
            "test_python.py",
            "-k",
            "contract_alone",
        ]
        if cli
        else ["node", "tests/reliability.test.js"]
    )
    result = subprocess.run(command, cwd=path, capture_output=True, text=True, timeout=30)
    if (
        result.returncode
        and "AssertionError" not in result.stderr + result.stdout
        and "ERR_ASSERTION" not in result.stdout
    ):
        raise RuntimeError((result.stderr + result.stdout)[-800:])
    return result.returncode != 0


def measure(path):
    for sub in ("tests", "web", "sdk", "lib", "examples", "python", "reports/provider", "deploy"):
        shutil.copytree(sub, path / sub)
    for file in ("package.json", "cli.mjs"):
        shutil.copy(file, path / file)
    if run(path, False) or run(path, True):
        raise RuntimeError("Baseline failed")
    results = {}
    for src, seeds in SEEDS.items():
        target = path / src
        original = target.read_text()
        for label, a, b in seeds:
            if a not in original:
                raise RuntimeError(label)
            target.write_text(original.replace(a, b, 1))
            results[label] = run(path, src == "lib/workspace.mjs")
            target.write_text(original)
    return results


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        scores = measure(Path(directory))
        print(
            json.dumps(
                {"seeds": len(scores), "caught": sum(scores.values()), "checks": scores}, indent=2
            )
        )
