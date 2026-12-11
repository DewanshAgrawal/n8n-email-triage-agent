"""Static checks that run in CI without n8n: the schema, the Switch and the data agree."""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WF = json.loads((ROOT / "workflows/email-triage.json").read_text())
NODES = {n["name"]: n for n in WF["nodes"]}


def schema():
    return json.loads(NODES["Triage output schema"]["parameters"]["inputSchema"])


def test_switch_has_one_branch_per_category_in_the_schema():
    enum = schema()["properties"]["category"]["enum"]
    rules = NODES["Route by category"]["parameters"]["rules"]["values"]
    assert [r["outputKey"] for r in rules] == enum
    for r in rules:
        cond = r["conditions"]["conditions"][0]
        assert cond["leftValue"] == "={{ $json.output.category }}"  # branches on the parsed output, no Code node
    assert NODES["Route by category"]["parameters"]["options"]["fallbackOutput"] == "extra"


def test_every_branch_is_wired():
    outs = WF["connections"]["Route by category"]["main"]
    assert len(outs) == len(schema()["properties"]["category"]["enum"]) + 1  # + fallback
    assert all(outs)


def test_agent_must_use_the_parser_and_no_code_nodes():
    assert NODES["Triage agent"]["parameters"]["hasOutputParser"] is True
    assert "Triage agent" in [l["node"] for l in WF["connections"]["Triage output schema"]["ai_outputParser"][0]]
    assert not [n for n in WF["nodes"] if n["type"] == "n8n-nodes-base.code"]


def test_schema_requires_every_field():
    s = schema()
    assert set(s["required"]) == set(s["properties"]) and s["additionalProperties"] is False


def test_eval_set_is_balanced_and_uses_known_categories():
    rows = list(csv.DictReader(open(ROOT / "data/eval_emails.csv", encoding="utf-8")))
    cats = [r["expected_category"] for r in rows]
    assert len(rows) == 30 and set(cats) == set(schema()["properties"]["category"]["enum"])
    assert all(cats.count(c) == 6 for c in set(cats))
