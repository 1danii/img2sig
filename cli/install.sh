#!/bin/zsh
# Import SVG signatures into Preview via AnnotationKit's legacy-signature migration.
# Usage: ./install.sh [--height PT] [--baseline FRAC] podpis1.svg [podpis2.svg ...]
# Requires: the terminal app has Full Disk Access (System Settings → Privacy & Security).
set -euo pipefail
cd "${0:A:h}"

CONT="$HOME/Library/Containers/com.apple.Preview/Data/Library/Preferences"
PLIST="$CONT/com.apple.Preview.signatures.plist"
FLAG="$HOME/Library/Group Containers/com.apple.PreviewLegacySignaturesConversion/Library/Preferences/com.apple.PreviewLegacySignaturesConversion"

[[ -x ./img2sig && ./img2sig -nt img2sig.swift ]] || swiftc -O img2sig.swift -o img2sig

if ! ls "$CONT" >/dev/null 2>&1; then
  echo "✗ No access to Preview's container. Give the terminal Full Disk Access and restart it." >&2
  exit 1
fi

osascript -e 'tell application "Preview" to quit' >/dev/null 2>&1 || true
sleep 1

# 1) AES key shared with Preview: generic password in the (file-based) login keychain.
KEY=$(security find-generic-password -s "Preview Signature Privacy" -a "Preview" -w 2>/dev/null || true)
if [[ -z "$KEY" ]]; then
  KEY=$(openssl rand -hex 16 | tr 'a-f' 'A-F')
  security add-generic-password -s "Preview Signature Privacy" -a "Preview" -l "Preview Signature Privacy" \
    -w "$KEY" -T /System/Applications/Preview.app
  echo "• created keychain item 'Preview Signature Privacy'"
fi

# 2) Legacy signature store that the migration reads (back up anything already there).
[[ -e "$PLIST" ]] && cp "$PLIST" "$PLIST.bak.$(date +%s)"
./img2sig --key "$KEY" --out "$PLIST" "$@"

# 3) Re-arm the one-shot migration.
defaults write "$FLAG" AKSignatureMigrationCompleted -bool false

echo
echo "Done. Open any PDF in Preview and click the signature button (Markup toolbar)."
echo "The imported signatures appear at the end of the list and sync via iCloud Keychain."
echo "If Preview asks for access to 'Preview Signature Privacy', choose Always Allow."
echo "Afterwards you can delete: $PLIST"
