"""Alert when no `daily` (or other `--name`) run succeeded recently (the Worker may have stopped).

Reads `gh run list --workflow daily.yml --json createdAt,conclusion` on stdin (newest first; not
`--status success`, which skipped a successful run) and exits 1 when the latest successful run is
older than `--max-hours` (30 by default), or when the input is unreadable: a silent check is worse
than a noisy one. Standard library only.
"""

import argparse
import json
import sys
from datetime import UTC, datetime

DEFAULT_MAX_HOURS = 30.0


def _now() -> datetime:
    return datetime.now(UTC)


def check(
    runs: list[dict], now: datetime, max_hours: float, name: str = "daily"
) -> tuple[bool, str]:
    """(fresh, message): fresh when the latest successful run is at most `max_hours` old."""
    succeeded = [run for run in runs if run.get("conclusion") == "success"]
    if not succeeded:
        return False, f"no successful {name} run found"
    created = datetime.fromisoformat(succeeded[0]["createdAt"].replace("Z", "+00:00"))
    age = (now - created).total_seconds() / 3600
    return (
        age <= max_hours,
        f"latest successful {name} run: {age:.1f} hours ago (limit {max_hours:g})",
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--max-hours", type=float, default=DEFAULT_MAX_HOURS)
    parser.add_argument("--name", default="daily", help="workflow watched, for the messages")
    args = parser.parse_args(argv)
    try:
        fresh, message = check(json.load(sys.stdin), _now(), args.max_hours, args.name)
    except (ValueError, KeyError, TypeError, IndexError, AttributeError):
        print(f"cannot read the list of runs: treating the {args.name} run as stale")
        return 1
    print(message)
    return 0 if fresh else 1


if __name__ == "__main__":
    sys.exit(main())
