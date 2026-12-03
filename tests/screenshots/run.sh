#!/bin/sh
set -eu
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
kind=${1:-project}
case "$kind" in
  project) fixture=Project; report=screenshots-project ;;
  *) echo 'Usage: tests/screenshots/run.sh [project] [NSH test options]' >&2; exit 2 ;;
esac
if [ $# -gt 0 ]; then
  shift
fi
unset TERMLEVEL_DAEMON_CHILD
# Place the temporary test runner inside gitignored artifacts/ so Git Changes
# captures never show untracked runner files, while rewriting the open() path
# relative to artifacts/.
mkdir -p "$project_dir/artifacts"
runner_base=$(mktemp "$project_dir/artifacts/.screenshot-$kind.XXXXXX")
runner="$runner_base.test.tsx"
trap 'rm -f "$runner" "$runner_base"' EXIT HUP INT TERM
sed 's|"./tests/screenshots/|"../tests/screenshots/|g' \
  "$project_dir/tests/screenshots/$fixture.acceptance.tsx" > "$runner"
"$project_dir/scripts/nsh" test "$runner" --target macos --junit "artifacts/$report.xml" "$@"
