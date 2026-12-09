# Termlevel shell integration for Zsh (OSC 133 semantic prompts + OSC 7 live CWD)
[[ -o interactive ]] || return
[[ -n "${__termlevel_zsh_loaded:-}" ]] && return
typeset -g __termlevel_zsh_loaded=1
typeset -g __termlevel_in_cmd=0
typeset -g __termlevel_last_pwd=""

__termlevel_url_encode() {
  emulate -L zsh
  setopt extendedglob no_multibyte
  local input="$1"
  local i len=${#input} ch hex out=""
  for (( i = 1; i <= len; i++ )); do
    ch="${input[i]}"
    case "$ch" in
      [a-zA-Z0-9._~/-]) out+="$ch" ;;
      *)
        printf -v hex '%%%02X' "'$ch"
        out+="$hex"
        ;;
    esac
  done
  REPLY="$out"
}

__termlevel_emit_pwd() {
  emulate -L zsh
  if [[ "$PWD" != "$__termlevel_last_pwd" ]]; then
    __termlevel_last_pwd="$PWD"
    __termlevel_url_encode "$PWD"
    builtin printf '\033]7;file://localhost%s\007' "$REPLY"
  fi
}

__termlevel_precmd() {
  local ret=$?
  emulate -L zsh
  if [[ "$__termlevel_in_cmd" == "1" ]]; then
    __termlevel_in_cmd=0
    builtin printf '\033]133;D;%d\007' "$ret"
  fi
  __termlevel_emit_pwd
  builtin printf '\033]133;A\007'
  if [[ "$PROMPT" != *$'\033]133;B\007'* ]]; then
    PROMPT="${PROMPT}"$'%{\033]133;B\007%}'
  fi
}

__termlevel_preexec() {
  emulate -L zsh
  __termlevel_in_cmd=1
  local cmd="${1[1,512]}"
  if [[ -n "$cmd" ]]; then
    __termlevel_url_encode "$cmd"
    builtin printf '\033]133;C;cmdline_url=%s\007' "$REPLY"
  else
    builtin printf '\033]133;C\007'
  fi
}

autoload -Uz add-zsh-hook
add-zsh-hook precmd __termlevel_precmd
add-zsh-hook preexec __termlevel_preexec
