#!/bin/bash
# Startprogramm des App-Bundles: öffnet ein Terminal-Fenster, in dem
# Praxisraum läuft. Solange das Fenster offen ist, läuft Praxisraum.
exec open -a Terminal "$(cd "$(dirname "$0")/../Resources" && pwd)/Praxisraum.command"
