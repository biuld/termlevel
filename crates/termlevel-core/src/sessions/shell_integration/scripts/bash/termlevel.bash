# Termlevel shell integration for Bash (macOS Bash 3.2+ and Linux Bash 4/5)
# Emits OSC 133 semantic prompts (A/B/C/D + cmdline_url) and OSC 7 live CWD.

if [ -n "${TERMLEVEL_BASH_LOGIN:-}" ]; then
  unset TERMLEVEL_BASH_LOGIN
  if [ -r /etc/profile ]; then
    . /etc/profile
  fi
  if [ -r "$HOME/.bash_profile" ]; then
    . "$HOME/.bash_profile"
  elif [ -r "$HOME/.bash_login" ]; then
    . "$HOME/.bash_login"
  elif [ -r "$HOME/.profile" ]; then
    . "$HOME/.profile"
  elif [ -r "$HOME/.bashrc" ]; then
    . "$HOME/.bashrc"
  fi
elif [ -r "$HOME/.bashrc" ]; then
  . "$HOME/.bashrc"
fi

case "$-" in
  *i*) ;;
  *) return 0 2>/dev/null || exit 0 ;;
esac

if [ -n "${__termlevel_bash_loaded:-}" ]; then
  return 0 2>/dev/null || exit 0
fi
__termlevel_bash_loaded=1
__termlevel_in_cmd=0
__termlevel_at_prompt=0
__termlevel_last_pwd=""
__termlevel_last_ret=0

__termlevel_url_encode() {
  local LC_ALL=C
  local input="$1"
  local len=${#input}
  local i=0 ch hex out=""
  while [ "$i" -lt "$len" ]; do
    ch="${input:$i:1}"
    case "$ch" in
      [a-zA-Z0-9._~/-]) out="${out}${ch}" ;;
      *)
        printf -v hex '%%%02X' "'$ch"
        out="${out}${hex}"
        ;;
    esac
    i=$((i + 1))
  done
  __termlevel_encoded="$out"
}

__termlevel_emit_pwd() {
  if [ "$PWD" != "$__termlevel_last_pwd" ]; then
    __termlevel_last_pwd="$PWD"
    __termlevel_url_encode "$PWD"
    builtin printf '\033]7;file://localhost%s\007' "$__termlevel_encoded"
  fi
}

__termlevel_precmd_start() {
  __termlevel_last_ret=$?
  __termlevel_at_prompt=0
  if [ "$__termlevel_in_cmd" = "1" ]; then
    __termlevel_in_cmd=0
    builtin printf '\033]133;D;%d\007' "$__termlevel_last_ret"
  fi
  return "$__termlevel_last_ret"
}

__termlevel_precmd_end() {
  __termlevel_emit_pwd
  builtin printf '\033]133;A\007'
  case "$PS1" in
    *$'\033]133;B\007'*) ;;
    *) PS1="${PS1}\[\033]133;B\007\]" ;;
  esac
  __termlevel_at_prompt=1
  return "$__termlevel_last_ret"
}

__termlevel_preexec() {
  if [ "$__termlevel_at_prompt" != "1" ]; then
    return 0
  fi
  case "$BASH_COMMAND" in
    __termlevel_precmd_start*|__termlevel_precmd_end*) return 0 ;;
  esac
  __termlevel_at_prompt=0
  __termlevel_in_cmd=1
  local cmd="${BASH_COMMAND:0:512}"
  if [ -n "$cmd" ]; then
    __termlevel_url_encode "$cmd"
    builtin printf '\033]133;C;cmdline_url=%s\007' "$__termlevel_encoded"
  else
    builtin printf '\033]133;C\007'
  fi
}

__termlevel_install_hooks() {
  if declare -p PROMPT_COMMAND 2>/dev/null | grep -q 'declare -a'; then
    PROMPT_COMMAND=(__termlevel_precmd_start "${PROMPT_COMMAND[@]}" __termlevel_precmd_end)
  elif [ -n "${PROMPT_COMMAND:-}" ]; then
    PROMPT_COMMAND="__termlevel_precmd_start; ${PROMPT_COMMAND%;}; __termlevel_precmd_end"
  else
    PROMPT_COMMAND="__termlevel_precmd_start; __termlevel_precmd_end"
  fi

  local existing_debug
  existing_debug="$(trap -p DEBUG 2>/dev/null || true)"
  if [ -n "$existing_debug" ]; then
    existing_debug="${existing_debug#trap -- \'}"
    existing_debug="${existing_debug%\' DEBUG}"
    trap "__termlevel_preexec; ${existing_debug}" DEBUG
  else
    trap '__termlevel_preexec' DEBUG
  fi
}

__termlevel_install_hooks
unset -f __termlevel_install_hooks
