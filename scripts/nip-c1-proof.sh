#!/usr/bin/env bash
# Prints a spec-compliant NIP-C1 (kind 30509) identity proof for this app.
#
# The proof on Zapstore today was written by pakstr@1.2.1, which puts the proof
# message in the event's `content`. NIP-C1 requires `content: ""`, so zsp v2 and
# the Zapstore relay reject it (`zsp check` shows `proof: null`). This script
# re-signs the message with the APK signing certificate and prints tags you can
# publish as a replacement event.
#
# Usage:
#   scripts/nip-c1-proof.sh <publisher-npub-or-hex> [expiry-days]
#
# Reads PAKSTR_NSEC from the environment or .env. The certificate key is derived
# in memory (pakstr's DeterministicSigningTool) and never written to disk.
#
# It downloads nothing: the BouncyCastle jars are expected in the maven cache
# location printed at the top if missing.
set -euo pipefail

APP_ID="com.routstr.chat"
PUBLISHER="${1:-}"
EXPIRY_DAYS="${2:-365}"
TOOL_DIR="${PAKSTR_TOOL_DIR:-}"
BC_VERSION="1.78.1"

if [[ -z "$PUBLISHER" ]]; then
  echo "usage: $0 <publisher-npub-or-hex> [expiry-days]" >&2
  echo "  e.g. $0 npub130mznv74rxs032peqym6g3wqavh472623mt3z5w73xq9r6qqdufs7ql29s" >&2
  exit 2
fi

# --- resolve the tool source -------------------------------------------------
if [[ -z "$TOOL_DIR" ]]; then
  for candidate in \
      "${TMPDIR:-/tmp}/pakstr" \
      "$HOME/src/pakstr" \
      "$HOME/projects/pakstr"; do
    if [[ -f "$candidate/tools/deterministic-app-signing/src/main/java/com/pakstr/signing/DeterministicSigningTool.java" ]]; then
      TOOL_DIR="$candidate"
      break
    fi
  done
fi
if [[ -z "$TOOL_DIR" ]]; then
  cat >&2 <<'EOF'
error: pakstr checkout not found.

Clone it once, then re-run:

  git clone --depth 1 https://git.nostrdev.com/stuff/pakstr "${TMPDIR:-/tmp}/pakstr"

or set PAKSTR_TOOL_DIR to an existing checkout.
EOF
  exit 1
fi

# --- resolve the signing secret ---------------------------------------------
if [[ -z "${PAKSTR_NSEC:-}" ]]; then
  if [[ -f .env ]]; then
    PAKSTR_NSEC="$(sed -n 's/^PAKSTR_NSEC=//p' .env | head -1 | tr -d '"'"'"' \r')"
  fi
fi
if [[ -z "${PAKSTR_NSEC:-}" ]]; then
  echo "error: PAKSTR_NSEC is not set and .env has no PAKSTR_NSEC" >&2
  exit 1
fi
export PAKSTR_NSEC

# --- resolve the publisher pubkey -------------------------------------------
if [[ "$PUBLISHER" == npub1* ]]; then
  PUBLISHER_HEX="$(nak decode "$PUBLISHER" 2>/dev/null | tr -d '[:space:]')" || true
  if [[ ! "$PUBLISHER_HEX" =~ ^[0-9a-f]{64}$ ]]; then
    echo "error: could not decode $PUBLISHER (is nak installed?)" >&2
    exit 1
  fi
else
  PUBLISHER_HEX="$PUBLISHER"
  if [[ ! "$PUBLISHER_HEX" =~ ^[0-9a-f]{64}$ ]]; then
    echo "error: publisher must be an npub1... or 64 lowercase hex characters" >&2
    exit 1
  fi
fi

# --- dependency jars ---------------------------------------------------------
JAVA_SRC="$TOOL_DIR/tools/deterministic-app-signing/src/main/java/com/pakstr/signing/DeterministicSigningTool.java"
SRC_DIR="$TOOL_DIR/tools/deterministic-app-signing/src/main/java"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

MAVEN="${HOME}/.m2/repository/org/bouncycastle"
CP=""
for jar in bcprov-jdk18on bcutil-jdk18on bcpkix-jdk18on; do
  path="$MAVEN/$jar/$BC_VERSION/$jar-$BC_VERSION.jar"
  if [[ ! -f "$path" ]]; then
    mkdir -p "$(dirname "$path")"
    curl -fsSL "https://repo1.maven.org/maven2/org/bouncycastle/$jar/$BC_VERSION/$jar-$BC_VERSION.jar" \
      -o "$path"
  fi
  CP="$CP:$path"
done
CP="${CP#:}"

# --- compile and run --------------------------------------------------------
javac -nowarn -cp "$CP" -d "$WORK/classes" "$JAVA_SRC" 2>/dev/null

NOW="$(date +%s)"
EXPIRY="$((NOW + EXPIRY_DAYS * 86400))"

OUTPUT="$(APP_NSEC="$PAKSTR_NSEC" java -cp "$CP:$WORK/classes" \
  com.pakstr.signing.DeterministicSigningTool \
  --app-id "$APP_ID" \
  --identity-proof "$PUBLISHER_HEX,$NOW,$EXPIRY")"

CERT="$(sed -n 's/.*certHash=\([0-9A-Fa-f]*\).*/\1/p' <<<"$OUTPUT" | tr 'A-F' 'a-f')"
SIG="$(sed -n 's/.*signature=\([^,]*\).*/\1/p' <<<"$OUTPUT")"
CREATED="$(sed -n 's/.*createdAt=\([0-9]*\).*/\1/p' <<<"$OUTPUT")"
EXP="$(sed -n 's/.*expiry=\([0-9]*\).*/\1/p' <<<"$OUTPUT")"

if [[ -z "$CERT" || -z "$SIG" || -z "$CREATED" || -z "$EXP" ]]; then
  echo "error: the signing tool did not return a proof" >&2
  echo "$OUTPUT" >&2
  exit 1
fi

cat <<EOF
NIP-C1 proof for $APP_ID, signed by certificate $CERT

Publish this as a kind 30509 event with an EMPTY content field, signed by the
publisher key. NIP-C1 requires content to be empty; the message is rebuilt from
these tags.

  kind:      30509
  d:         $CERT
  signature: $SIG
  expiry:    $EXP
  created_at:$CREATED
  content:   ""

The signed message (for reference only, do not send it):

  Verifying at $CREATED until $EXP that I control the following Nostr public key: $PUBLISHER_HEX

With nak, signing as the publisher account:

  nak event -k 30509 \\
    --created-at $CREATED \\
    -t d=$CERT \\
    -t signature=$SIG \\
    -t expiry=$EXP \\
    --content '' \\
    --sec <publisher-nsec-or-bunker> \\
    wss://relay.zapstore.dev

--created-at is mandatory: the certificate signature covers that exact number,
and nak would otherwise stamp the publishing time. The relay rejects a mismatch
with "certificate signature: verification failed".

Then confirm with:

  zsp check
EOF
