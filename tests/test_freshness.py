import io
import json
from datetime import UTC, datetime, timedelta

import pytest

from veille_llm import freshness
from veille_llm.freshness import check, main

NOW = datetime(2026, 11, 24, 12, 0, tzinfo=UTC)


def run_at(hours_ago: float, conclusion: str = "success") -> dict:
    created = (NOW - timedelta(hours=hours_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {"createdAt": created, "conclusion": conclusion}


def test_a_recent_successful_run_is_fresh():
    fresh, message = check([run_at(3)], NOW, 30)
    assert fresh is True
    assert "3.0 hours" in message


def test_an_old_successful_run_is_stale():
    fresh, message = check([run_at(31)], NOW, 30)
    assert fresh is False
    assert "31.0 hours" in message


def test_no_run_at_all_is_stale():
    assert check([], NOW, 30) == (False, "no successful daily run found")


def test_only_the_latest_run_counts():
    assert check([run_at(2), run_at(100)], NOW, 30)[0] is True


def test_the_latest_run_that_succeeded_counts_not_a_newer_failure_or_pending_one():
    runs = [run_at(1, ""), run_at(2, "failure"), run_at(5), run_at(100)]
    fresh, message = check(runs, NOW, 30)
    assert fresh is True
    assert "5.0 hours" in message


def test_only_failed_runs_is_stale():
    assert check([run_at(1, "failure")], NOW, 30) == (False, "no successful daily run found")


@pytest.mark.parametrize(
    "raw", ["{", "[]", '[{"createdAt": "not a date"}]', '[{"nope": 1}]', '"x"']
)
def test_unreadable_input_is_stale_not_a_crash(monkeypatch, capsys, raw):
    monkeypatch.setattr(freshness.sys, "stdin", io.StringIO(raw))
    assert main([]) == 1
    assert capsys.readouterr().out.strip()  # says why


def test_main_reads_runs_on_stdin_and_answers_by_exit_code(monkeypatch):
    runs = json.dumps([run_at(3)])
    monkeypatch.setattr(freshness, "_now", lambda: NOW)
    monkeypatch.setattr(freshness.sys, "stdin", io.StringIO(runs))
    assert main([]) == 0
    monkeypatch.setattr(freshness.sys, "stdin", io.StringIO(runs))
    assert main(["--max-hours", "2"]) == 1


def test_the_message_names_the_workflow_it_watches(capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO("[]"))
    assert freshness.main(["--name", "weekly"]) == 1
    assert "weekly" in capsys.readouterr().out
