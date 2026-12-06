#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=0
MERGE=0
MESSAGE_PARTS=()
MESSAGE_FILE=''
TRAILERS=()

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/smart-commit.sh [--dry-run] [--merge]
                               [-m <message>]... [-F <file>] [--trailer '<Key>: <value>']...

Without a message, changes are grouped and committed with generated
Conventional Commit subjects. With -m or -F, all substantive changes go
into one commit with that message (subject, body and trailers as given).
-m may be repeated (each becomes a paragraph, as with git commit);
-F - reads the message from stdin. A message file inside the repo is
never committed. If a commit fails (for example the pre-commit hook),
its files are unstaged so the script can be rerun.
--trailer appends a trailer line, e.g. --trailer 'Refs: #459'.
Pre-commit hooks always run.
USAGE
}

need_value() {
  if [[ $# -lt 2 || -z "$2" ]]; then
    echo "Error: $1 requires a value." >&2
    usage
    exit 2
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      ;;
    --merge)
      MERGE=1
      ;;
    -m|--message)
      need_value "$@"
      MESSAGE_PARTS+=("$2")
      shift
      ;;
    -F|--file)
      need_value "$@"
      MESSAGE_FILE="$2"
      shift
      ;;
    --trailer)
      need_value "$@"
      if [[ "$2" == *$'\n'* || "$2" == *$'\r'* || ! "$2" =~ ^[A-Za-z0-9-]+:[[:space:]]*[^[:space:]] ]]; then
        echo "Error: --trailer must be one line like 'Key: value' (got: $2)." >&2
        exit 2
      fi
      TRAILERS+=("$2")
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
  shift
done

if [[ "${#MESSAGE_PARTS[@]}" -gt 0 && -n "$MESSAGE_FILE" ]]; then
  echo 'Error: use -m or -F, not both.' >&2
  exit 2
fi

CUSTOM_MESSAGE=''
MESSAGE_FILE_REL=''
if [[ "$MESSAGE_FILE" == '-' ]]; then
  CUSTOM_MESSAGE="$(cat)"
elif [[ -n "$MESSAGE_FILE" ]]; then
  if [[ ! -f "$MESSAGE_FILE" ]]; then
    echo "Error: message file not found: $MESSAGE_FILE" >&2
    exit 2
  fi
  CUSTOM_MESSAGE="$(cat -- "$MESSAGE_FILE")"
  # Ask git (not pwd, whose spelling can differ from git's top level on
  # Windows) whether the file is in this repo, and where.
  msg_dir="$(dirname -- "$MESSAGE_FILE")"
  if msg_top="$(git -C "$msg_dir" rev-parse --show-toplevel 2>/dev/null)" \
    && our_top="$(git rev-parse --show-toplevel 2>/dev/null)" \
    && [[ "$msg_top" == "$our_top" ]]; then
    MESSAGE_FILE_REL="$(git -C "$msg_dir" rev-parse --show-prefix)$(basename -- "$MESSAGE_FILE")"
  fi
elif [[ "${#MESSAGE_PARTS[@]}" -gt 0 ]]; then
  for part in "${MESSAGE_PARTS[@]}"; do
    if [[ -n "$CUSTOM_MESSAGE" ]]; then
      CUSTOM_MESSAGE+=$'\n\n'
    fi
    CUSTOM_MESSAGE+="$part"
  done
fi

if [[ -n "$MESSAGE_FILE" || "${#MESSAGE_PARTS[@]}" -gt 0 ]]; then
  if [[ -z "$(printf '%s' "$CUSTOM_MESSAGE" | tr -d '[:space:]')" ]]; then
    echo 'Error: commit message is empty.' >&2
    exit 2
  fi
fi

if [[ "${#TRAILERS[@]}" -gt 0 ]]; then
  if [[ -z "$CUSTOM_MESSAGE" ]]; then
    echo 'Error: --trailer needs a message (-m or -F).' >&2
    exit 2
  fi
  # git places trailers correctly: appended to an existing trailer block,
  # or as a new paragraph after the subject/body. --no-divider keeps a
  # '---' body line, and an unused commentChar keeps '#459 ...' lines.
  TRAILER_ARGS=()
  for trailer in "${TRAILERS[@]}"; do
    TRAILER_ARGS+=(--trailer "$trailer")
  done
  CUSTOM_MESSAGE="$(printf '%s\n' "$CUSTOM_MESSAGE" | git -c core.commentChar=$'\x1f' interpret-trailers --no-divider --if-exists addIfDifferent "${TRAILER_ARGS[@]}")"
fi

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo 'Error: must run inside a git repository.' >&2
  exit 1
fi

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

# Every commit path, --merge included, runs the pre-commit hook.
git config core.hooksPath .githooks

if [[ ! -f ".githooks/pre-commit" ]]; then
  echo 'Error: .githooks/pre-commit is missing.' >&2
  exit 1
fi

HOOK=.githooks/pre-commit

# The hook's mode as the index holds it before the chmod below: HEAD's, or a
# merge's result. With a merge conflict in the hook (no stage 0), the mode git
# gives the merged file. Empty when it isn't tracked. Reads only the index, so
# an unborn HEAD is fine.
hook_intended_mode() {
  local entries
  entries="$(git ls-files -s -- "$HOOK" 2>/dev/null || true)"
  [[ -n "$entries" ]] || return 0
  # With a conflict, git's own three-way rule for modes: a side that is missing
  # takes the other; a side that kept the base mode takes the other's.
  awk '
    { split($0, f, /[ \t]/); mode[f[3]] = f[1] }
    END {
      if ("0" in mode) { print mode["0"]; exit }
      if (!("2" in mode)) { print mode["3"]; exit }
      if (!("3" in mode)) { print mode["2"]; exit }
      if (("1" in mode) && mode["2"] == mode["1"]) { print mode["3"]; exit }
      print mode["2"]
    }' <<<"$entries"
}
HOOK_INTENDED_MODE="$(hook_intended_mode)"

# Git skips a hook that isn't executable. Where the filesystem tracks modes and
# the hook is tracked as 100644, this leaves a mode-only change in the work
# tree on this and every later run; it is kept out of commits below.
chmod +x "$HOOK" 2>/dev/null || true

# Plain UTF-8 paths in listings (core.quotePath would C-quote them).
gitq() {
  git -c core.quotePath=false "$@"
}

# After staging: if the hook is staged as executable only because of the chmod
# above, stage it with the mode the index held before it. Its content is kept.
restore_hook_index_mode() {
  local staged
  [[ "$HOOK_INTENDED_MODE" == '100644' ]] || return 0
  staged="$(git ls-files -s -- "$HOOK" 2>/dev/null | cut -d' ' -f1 || true)"
  [[ "$staged" == '100755' ]] || return 0
  git update-index --chmod=-x -- "$HOOK"
}


if [[ "$MERGE" -eq 1 ]]; then
  if ! git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    echo 'Error: --merge requires a merge in progress.' >&2
    exit 1
  fi
  git diff --check
  git diff --cached --check
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo '[DRY-RUN] Complete pending merge with tracked changes only:'
    # Leave out the hook when only the chmod above changed it: the real run
    # restores its mode, so the merge commit won't touch it.
    if [[ "$HOOK_INTENDED_MODE" == '100644' ]]       && git -c core.fileMode=false diff HEAD --quiet -- "$HOOK"       && git diff --cached HEAD --quiet -- "$HOOK"; then
      gitq diff HEAD --name-only | { grep -vxF -- "$HOOK" || true; }
    else
      gitq diff HEAD --name-only
    fi
    if [[ -n "$CUSTOM_MESSAGE" ]]; then
      echo '[DRY-RUN] Message:'
      printf '%s\n' "$CUSTOM_MESSAGE" | sed 's/^/  | /'
    fi
    exit 0
  fi
  # Include resolved tracked files, leaving unrelated untracked work alone.
  git add -u
  restore_hook_index_mode
  if [[ -n "$CUSTOM_MESSAGE" ]]; then
    printf '%s\n' "$CUSTOM_MESSAGE" | git commit -F -
  else
    git commit --no-edit
  fi
  exit 0
fi

if [[ "$(git diff --name-only --cached | wc -l | tr -d ' ')" != "0" ]]; then
  echo 'Error: staged changes detected.' >&2
  echo 'Run this workflow from a clean index (unstaged/untracked changes only).' >&2
  exit 1
fi

mapfile -t TRACKED_FILES < <(gitq diff --name-only)
mapfile -t UNTRACKED_FILES < <(gitq ls-files --others --exclude-standard)
mapfile -t DELETED_FILES < <(gitq diff --name-only --diff-filter=D)

declare -A IS_DELETED=()
for file in "${DELETED_FILES[@]}"; do
  IS_DELETED["$file"]=1
done

declare -A CANDIDATE=()
for file in "${TRACKED_FILES[@]}" "${UNTRACKED_FILES[@]}"; do
  [[ -n "$file" ]] && CANDIDATE["$file"]=1
done

if [[ -n "$MESSAGE_FILE_REL" && -n "${CANDIDATE[$MESSAGE_FILE_REL]:-}" ]]; then
  unset 'CANDIDATE[$MESSAGE_FILE_REL]'
  echo "Not committing the message file: $MESSAGE_FILE_REL"
fi

# The chmod above, not the user, made a tracked hook's mode-only change: never
# commit it. A content change to the hook is still committed, with its tracked
# mode (restore_hook_index_mode).
if [[ -n "${CANDIDATE[$HOOK]:-}" ]] \
  && git ls-files --error-unmatch -- "$HOOK" >/dev/null 2>&1 \
  && git -c core.fileMode=false diff --quiet -- "$HOOK"; then
  unset 'CANDIDATE[$HOOK]'
  echo "Not committing $HOOK: only its mode differs (made executable so it can run)."
  echo "  It is tracked as 100644; tracking it as executable is a change of its own (see #450)."
fi

if [[ "${#CANDIDATE[@]}" -eq 0 ]]; then
  echo 'No unstaged or untracked changes found.'
  exit 0
fi

is_substantive_change() {
  local file="$1"

  if [[ -n "${IS_DELETED[$file]:-}" ]]; then
    return 0
  fi

  if git ls-files --error-unmatch -- "$file" >/dev/null 2>&1; then
    # Content first, modes ignored: older git ignores a mode-only change under
    # -w and newer git doesn't.
    if ! git -c core.fileMode=false diff -w --quiet -- "$file"; then
      return 0
    fi
    # The hook's mode is the chmod above, never the user's change.
    [[ "$file" != "$HOOK" ]] || return 1
    # Any other mode change (e.g. chmod +x) is substantive on every git.
    local summary
    summary="$(gitq diff --summary -- "$file")"
    [[ "$summary" == *' mode change '* ]]
    return
  fi

  if [[ ! -f "$file" ]]; then
    return 1
  fi

  grep -q '[^[:space:]]' "$file"
}

is_version_only_package_manifest() {
  local file="$1"

  [[ "$file" =~ ^packages/[^/]+/package\.json$ ]] || return 1
  git cat-file -e "HEAD:$file" 2>/dev/null || return 1
  diff -q \
    <(git show "HEAD:$file" | sed '/^[[:space:]]*"version"[[:space:]]*:/d') \
    <(sed '/^[[:space:]]*"version"[[:space:]]*:/d' "$file") \
    >/dev/null
}

group_for_file() {
  local file="$1"

  if is_version_only_package_manifest "$file"; then
    echo 'chore:release'
    return
  fi

  if [[ "$file" =~ ^packages/([^/]+)/ ]]; then
    echo "pkg:${BASH_REMATCH[1]}"
    return
  fi

  if [[ "$file" =~ ^harness/ ]]; then
    echo 'test:harness'
    return
  fi

  if [[ "$file" =~ ^\.ai/ ]] || [[ "$file" == 'AGENTS.md' ]] || [[ "$file" == 'GEMINI.md' ]] || [[ "$file" == '.cursorrules' ]]; then
    echo 'chore:adf-context'
    return
  fi

  if [[ "$file" =~ ^\.github/workflows/ ]]; then
    echo 'ci:workflows'
    return
  fi

  if [[ "$file" =~ ^\.github/ ]]; then
    echo 'docs:github'
    return
  fi

  if [[ "$file" =~ ^scripts/ ]] || [[ "$file" =~ ^\.githooks/ ]]; then
    echo 'chore:scripts'
    return
  fi

  if [[ "$file" =~ ^\.(gitattributes|gitignore|mcp\.json)$ ]] || [[ "$file" == "pnpm-lock.yaml" ]] || [[ "$file" == "pnpm-workspace.yaml" ]] || [[ "$file" == "package.json" ]] || [[ "$file" == "tsconfig.base.json" ]] || [[ "$file" == "tsconfig.json" ]]; then
    echo 'chore:repo'
    return
  fi

  if [[ "$file" =~ \.md$ ]]; then
    echo 'docs:repo'
    return
  fi

  echo 'chore:misc'
}

commit_message_for_group() {
  local group="$1"

  case "$group" in
    pkg:*)
      local scope="${group#pkg:}"
      echo "feat(${scope}): apply logical updates"
      ;;
    ci:workflows)
      echo 'ci(workflows): update governance automation'
      ;;
    docs:github)
      echo 'docs(github): refresh templates and metadata'
      ;;
    docs:repo)
      echo 'docs(repo): update project documentation'
      ;;
    test:harness)
      echo 'test(harness): freeze routing benchmark evidence'
      ;;
    chore:adf-context)
      echo 'chore(adf): refresh project context'
      ;;
    chore:release)
      local version
      version="$(node -p "require('./packages/cli/package.json').version")"
      echo "chore(release): bump workspace packages to $version"
      ;;
    chore:scripts)
      echo 'chore(scripts): update commit automation workflow'
      ;;
    chore:repo)
      echo 'chore(repo): update repository configuration'
      ;;
    *)
      echo 'chore(misc): apply maintenance updates'
      ;;
  esac
}

declare -A GROUP_FILES=()
declare -A SEEN_GROUP=()
GROUP_ORDER=()
IGNORED_FILES=()

while IFS= read -r file; do
  if is_substantive_change "$file"; then
    group="$(group_for_file "$file")"
    GROUP_FILES["$group"]+="$file"$'\n'
    if [[ -z "${SEEN_GROUP[$group]:-}" ]]; then
      SEEN_GROUP["$group"]=1
      GROUP_ORDER+=("$group")
    fi
  else
    IGNORED_FILES+=("$file")
  fi
done < <(printf '%s\n' "${!CANDIDATE[@]}" | sort)

if [[ "${#GROUP_ORDER[@]}" -eq 0 ]]; then
  echo 'Only whitespace/EOL-only changes detected. No commits created.'
  exit 0
fi

if [[ "${#IGNORED_FILES[@]}" -gt 0 ]]; then
  echo 'Ignoring whitespace-only changes in:'
  for file in "${IGNORED_FILES[@]}"; do
    echo "  - $file"
  done
fi

if [[ -n "$CUSTOM_MESSAGE" ]]; then
  # One commit with the caller's message, holding every group's files.
  ALL_FILES=''
  for group in "${GROUP_ORDER[@]}"; do
    ALL_FILES+="${GROUP_FILES[$group]}"
  done
  mapfile -t files < <(printf '%s' "$ALL_FILES" | sed '/^$/d')
  git add -A -- "${files[@]}"
  restore_hook_index_mode
  if git diff --cached --quiet; then
    git reset -q -- "${files[@]}"
    echo 'Nothing to commit after staging.'
    exit 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo
    echo '[DRY-RUN] Commit (custom message):'
    printf '%s\n' "$CUSTOM_MESSAGE" | sed 's/^/  | /'
    for file in "${files[@]}"; do
      echo "  - $file"
    done
    git reset -q -- "${files[@]}"
  else
    echo
    echo "Creating commit: $(printf '%s\n' "$CUSTOM_MESSAGE" | head -n 1)"
    if ! printf '%s\n' "$CUSTOM_MESSAGE" | git commit -F -; then
      git reset -q -- "${files[@]}"
      echo 'Error: commit failed (see above); changes were unstaged, fix and rerun.' >&2
      exit 1
    fi
  fi
  GROUP_ORDER_FOR_COMMITS=()
else
  GROUP_ORDER_FOR_COMMITS=("${GROUP_ORDER[@]}")
fi

COMMITS_MADE=0
for group in "${GROUP_ORDER_FOR_COMMITS[@]}"; do
  msg="$(commit_message_for_group "$group")"
  mapfile -t files < <(printf '%s' "${GROUP_FILES[$group]}" | sed '/^$/d')

  if [[ "${#files[@]}" -eq 0 ]]; then
    continue
  fi

  git add -A -- "${files[@]}"
  restore_hook_index_mode

  if git diff --cached --quiet; then
    git reset -q -- "${files[@]}"
    continue
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo
    echo "[DRY-RUN] Commit: $msg"
    for file in "${files[@]}"; do
      echo "  - $file"
    done
    git reset -q -- "${files[@]}"
  else
    echo
    echo "Creating commit: $msg"
    if ! git commit -m "$msg"; then
      git reset -q -- "${files[@]}"
      echo "Error: commit failed (see above); this group's changes were unstaged, fix and rerun." >&2
      if [[ "$COMMITS_MADE" -gt 0 ]]; then
        echo "       $COMMITS_MADE earlier group commit(s) from this run were kept." >&2
      fi
      exit 1
    fi
    COMMITS_MADE=$((COMMITS_MADE + 1))
  fi
done

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo
  echo 'Dry-run complete. No commits were created.'
else
  echo
  echo 'Commit workflow complete.'
fi

# -- State staleness warning --
# If any feat: commit was created but .ai/state.adf wasn't in the changeset, warn.
HAS_FEAT=0
STATE_TOUCHED=0
for group in "${GROUP_ORDER[@]}"; do
  if [[ -n "$CUSTOM_MESSAGE" ]]; then
    msg="$CUSTOM_MESSAGE"
  else
    msg="$(commit_message_for_group "$group")"
  fi
  if [[ "$msg" == feat* ]]; then
    HAS_FEAT=1
  fi
  files_in_group="${GROUP_FILES[$group]}"
  if echo "$files_in_group" | grep -q '\.ai/state\.adf'; then
    STATE_TOUCHED=1
  fi
done

if [[ "$DRY_RUN" -eq 0 && "$HAS_FEAT" -eq 1 && "$STATE_TOUCHED" -eq 0 && -f ".ai/state.adf" ]]; then
  echo
  echo '  [warn] feat: commit created but .ai/state.adf was not updated.'
  echo '         Consider updating STATE to reflect the new milestone/feature.'
fi
