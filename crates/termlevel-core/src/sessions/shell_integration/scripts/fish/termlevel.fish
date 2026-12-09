# Termlevel shell integration for Fish (3.x and 4.x)
# Loaded automatically via XDG_DATA_DIRS/fish/vendor_conf.d without altering user config.fish.
status is-interactive; or return
set -q __termlevel_fish_loaded; and return
set -g __termlevel_fish_loaded 1
set -g __termlevel_last_pwd ""

function __termlevel_emit_pwd
    if test "$PWD" != "$__termlevel_last_pwd"
        set -g __termlevel_last_pwd "$PWD"
        set -l encoded (string replace -a '%2F' '/' -- (string escape --style=url -- "$PWD"))
        printf '\033]7;file://localhost%s\007' "$encoded"
    end
end

# Emit OSC 7 on startup and directory changes for both Fish 3.x and 4.x.
function __termlevel_fish_pwd_hook --on-event fish_prompt
    __termlevel_emit_pwd
end

# Fish 4.0+ natively emits OSC 133 A/B/C/D; emit them explicitly on Fish 3.x and older.
if string match -qr '^[123]\.' -- "$FISH_VERSION"
    function __termlevel_fish_prompt --on-event fish_prompt
        printf '\033]133;A\007'
    end

    function __termlevel_fish_preexec --on-event fish_preexec
        set -l cmd (string sub -l 512 -- "$argv[1]")
        if test -n "$cmd"
            set -l encoded (string escape --style=url -- "$cmd")
            printf '\033]133;C;cmdline_url=%s\007' "$encoded"
        else
            printf '\033]133;C\007'
        end
    end

    function __termlevel_fish_postexec --on-event fish_postexec
        set -l ret $status
        printf '\033]133;D;%d\007' "$ret"
    end

    function __termlevel_fish_cancel --on-event fish_cancel
        printf '\033]133;D;130\007'
    end
end
