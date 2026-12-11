#!/bin/bash
# Startet Praxisraum im Terminal. Notfallbefehle, z. B.:
#   /Applications/Praxisraum.app/Contents/Resources/Praxisraum.command reset-password <benutzer>
cd "$(dirname "$0")" || exit 1
printf '\033]0;Praxisraum\007'
# Tesseract (Texterkennung) aus Homebrew finden.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
exec ./node/bin/node ./app/launcher.mjs "$@"
