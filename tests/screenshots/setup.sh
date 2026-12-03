#!/bin/sh
set -eu

# Creates the clean shell wrapper used by the screenshot acceptance tests so
# captured terminals never load personal shell startup files or prompts.

home=/tmp/termlevel-screenshot-home
shell=/tmp/termlevel-screenshot-shell

mkdir -p "$home"

cat > "$shell" <<'EOF'
#!/bin/sh
unset ENV BASH_ENV PROMPT_COMMAND
export HOME=/tmp/termlevel-screenshot-home
export BASH_SILENCE_DEPRECATION_WARNING=1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PS1='❯ '
exec /bin/bash --noprofile --norc -i
EOF
chmod +x "$shell"

echo "Screenshot shell is ready at $shell"
