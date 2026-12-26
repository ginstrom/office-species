#!/bin/zsh
# Double-click in Finder. Opens the newest script; the booth itself lives in the skill.
cd "${0:A:h}/../.." || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
exec python3 .agents/skills/narration-booth/scripts/booth.py --open "$@"
