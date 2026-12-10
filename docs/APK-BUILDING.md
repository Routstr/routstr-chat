# Building and publishing the Routstr Chat APK

The web app (`out/`, a Next.js static export) is packaged as a signed, installable
Android APK by [pakstr](https://git.nostrdev.com/stuff/pakstr), and published to
Zapstore by [zsp v2](https://github.com/zapstore/zsp).

Two different keys are involved. Keep them straight:

| Key | What it does | Where it lives |
|---|---|---|
| **APK signing root** (`PAKSTR_NSEC`) | Derives the P-256 APK signing key from `nsec + appId`. Decides what Android accepts as an update. | `.env`, mode 0600, never committed |
| **Publisher key** (`npub130mznv…`) | Signs the Zapstore listing (kind 32267), release (30063) and asset (3063) events. What Zapstore shows as the developer. | Bunker (`SIGN_WITH=bunker://…`), never on disk |

They are **not** the same key. The APK signing root is `npub1veu7js…`; the
publisher is `npub130mznv…`. Confirmed: deriving a keystore from `.env` +
`com.routstr.chat` yields certificate `42c65e36…`, byte-identical to the APK
published on Zapstore.

## Fixed facts

- `appId` is `com.routstr.chat`. It is an input to the signing-key derivation and
  cannot change without breaking updates.
- The release certificate is
  `42c65e3625bcdd0587a50c203ad37316963226d1cffdc707bebd76ebf30bf182`.
  Every APK must carry it or Android refuses the update.
- Releases published so far: `0.3.7` (code 3), `0.4.0` (code 4, published
  2026-12-10, release `ad97b71e…`, APK `55ae6579…` on `cdn.zapstore.dev`).
  **versionCode must increase at every publish.**

## Build a release

```sh
# 1. Bump the version in package.json and pakstr.yaml (versionName + versionCode).
# 2. Build the static site. NEXT_PUBLIC_APP_VERSION is inlined here, so the
#    bump must happen before this step.
pnpm install
pnpm build                       # -> out/

# 3. Build and sign. pakstr shells out to `docker`; on a podman-only machine
#    ~/bin/docker is a shim that strips uid=0/gid=0 from --tmpfs.
pnpm dlx pakstr@1.2.1 build      # -> build/com.routstr.chat.apk (unsigned)
pnpm dlx pakstr@1.2.1 sign       # signs in place, derives the key in tmpfs

# 4. Verify the signer is the release certificate. If this is not 42c65e36…, stop:
#    the APK would not install over the published one.
apksigner verify --print-certs build/com.routstr.chat.apk | grep 'SHA-256 digest'
```

`pakstr run` also works, but it will stop after signing: `pakstr.yaml` sets
`publish.zapstore.enabled: false` and `publish.upload.enabled: false`, because
publishing moved to zsp v2 (see below).

The pakstr builder image is ~520 MB compressed and the Gradle build takes about
four minutes on a cold cache. The image is
`git.nostrdev.com/stuff/pakstr/android-builder:latest`.

### Notes for this machine

- No Docker daemon; podman 5.8.9 with the `~/bin/docker` shim.
- `pakstr` needs `pnpm dlx` rather than a global install.
- Disk: the build needs roughly 8 GB free (node_modules, Gradle workspace, the
  builder image). `podman image prune -f` reclaims dangling layers if needed.

## Publishing: zsp v2, not pakstr

Zapstore moved to `zsp` v2, which is a different tool with a different
`zapstore.yaml` format. Use it instead of `pakstr publish`:

```sh
export SIGN_WITH='bunker://…'    # the npub130mznv… bunker
export RELAYS='wss://relay.zapstore.dev'
zsp check                        # read-only: listing, proof, published version
zsp publish -q                   # signs and publishes
```

`zsp` is not packaged for Fedora. Install the release binary:

```sh
curl -sSL -o /tmp/zsp \
  https://github.com/zapstore/zsp/releases/download/v2.2.0/zsp-2.2.0-linux-amd64
install -m 755 /tmp/zsp ~/.local/bin/zsp && zsp -v   # v2.2.0
```

`SIGN_WITH` must be **exported**, or it must live in `.env`. Shells differ and
the failure is silent: `zsp` just reports no signer and `authorized: false`.

| shell | exported (works) | not exported (silently ignored) |
|---|---|---|
| fish | `set -x SIGN_WITH 'bunker://…'` | `set SIGN_WITH 'bunker://…'` |
| bash/zsh | `export SIGN_WITH='bunker://…'` | `SIGN_WITH='bunker://…'; zsp check` |
| posix one-shot | `SIGN_WITH='bunker://…' zsp check` | — |

Putting it in `.env` avoids the question entirely:

```sh
printf 'SIGN_WITH=%s\n' 'bunker://…' >> .env
chmod 600 .env        # zsp refuses .env files other users can read
zsp check
```

`.env` is gitignored. Keep it mode 0600, since anything that can read it can
sign as the publisher while the bunker is connected.

`zapstore.yaml` in this repo is written for zsp v2 (see the reference at
`zsp skill`). `release_source` points at the local APK, so the run uploads it
to `BLOSSOM_URL` (default `https://cdn.zapstore.dev`). Keep the committed file
pointing at the tagged release URL once the APK is attached somewhere public.

### Resolved: the live C1 proof was not spec-compliant

`zsp v2.2.0` reports the app as `listed: true` but `proof: null` and
`authorized: false`, so it refuses to publish. The cause is the **only**
kind-30509 event on the relay, authored by `8bf629b3…` on 2026-09-05:

```
content: "Verifying at 1788641859 until 1820177859 that I control the following
          Nostr public key: 8bf629b3…"
```

NIP-C1 (and zsp's `ValidateActiveProofEvent`) require `content` to be **empty**;
the signed message is reconstructed from the tags. The live event carries it in
`content`, so every verifier rejects it. It was created by
`pakstr@1.2.1`: `packages/cli/src/core/zapStore.ts` builds the event with
`content: formatIdentityProofMessage(...)`. zsp v2's equivalent
(`internal/identity/x509.go` → `ToEventTags`) emits only the tags and leaves
`content` empty. Versions are not interchangeable here.

Fix is a one-command script, then publishing the event it prints:

```sh
scripts/nip-c1-proof.sh npub130mznv74rxs032peqym6g3wqavh472623mt3z5w73xq9r6qqdufs7ql29s
```

It derives the certificate key from `PAKSTR_NSEC` (in memory only) and prints a
`kind 30509` event body with `d`, `signature`, `expiry`, `created_at` and
`content: ""`. Publish that signed by the publisher key. `nak` does it directly,
including bunker logins:

```sh
nak event -k 30509 \
  -t d=42c65e36…  -t signature=<printed>  -t expiry=<printed> \
  --content '' \
  --sec "$PUBLISHER_BUNKER_URL" \
  wss://relay.zapstore.dev
```

`zsp publish` does the same when `HOTBOX_SOCKET`/`HOTBOX_PIN` are exported, but
that path needs hotbox to hold the keystore, which is not set up here.

The signature is verified offline with `openssl dgst -sha256 -verify` against
the certificate inside the APK, so a wrong proof fails before publishing, not
after. Confirm the result with `zsp check`: `proof` must be non-null and
`authorized` must be `true` with `SIGN_WITH` set.

**Done on 2026-12-10.** The relay now holds a single kind-30509 event for
`42c65e36…`, `content: ""`, `created_at` matching the signed message
(event `b8e249b1…`, expires 2027-12-10). `zsp check` reports
`proof.owner = npub130mznv…` and `published_version_code = 3`. The section above
stays as the record of what was wrong and how to redo it if the proof ever
lapses.

## Releasing, end to end

1. Bump `package.json`, `pakstr.yaml` (`versionName`, `versionCode`).
2. `pnpm build`.
3. `pnpm dlx pakstr@1.2.1 build && pnpm dlx pakstr@1.2.1 sign`.
4. Check the signer digest is `42c65e36…`.
5. Attach the APK to a public release (GitHub release on `routstr/routstr-chat`,
   or a Blossom upload) and point `zapstore.yaml` `release_source` at it.
6. `zsp check`, then `zsp publish -q` with `SIGN_WITH` set from the bunker.
7. `zsp check` again: `published_version_code` should now be the new code.

## Secrets

- Never commit `.env`, the nsec, or a keystore. `.env` is gitignored and must be
  mode 0600 (`zsp` refuses a `.env` other users can read).
- The bunker URL and PIN belong in `.env` too, and it stays owner-only.
- If the APK signing root is lost, the app can never be updated — Android has no
  way to change a signer without a signing lineage. Back it up somewhere safe.

## Publishing the NIP-C1 proof (step by step)

Run the script, then publish what it prints. `nak` signs with a bunker directly,
so no nsec has to be on this machine:

```sh
cd ~/projects/routstr_main/routstr-chat

PAKSTR_TOOL_DIR=/tmp/pakstr \
  ./scripts/nip-c1-proof.sh npub130mznv74rxs032peqym6g3wqavh472623mt3z5w73xq9r6qqdufs7ql29s
```

Use the `signature` and `expiry` values it prints in place of the placeholders:

```sh
nak event -k 30509 \
  --created-at <created_at from the script> \
  -t d=42c65e3625bcdd0587a50c203ad37316963226d1cffdc707bebd76ebf30bf182 \
  -t signature=<signature from the script> \
  -t expiry=<expiry from the script> \
  --content '' \
  --sec 'bunker://<remote-signer>?relay=…&secret=…' \
  wss://relay.zapstore.dev
```

`--created-at` is not optional. The certificate signature covers the exact
`created_at` value, so without it `nak` stamps the publishing time and the relay
answers `certificate signature: verification failed`. That is the failure this
command is written to avoid.

Note also `--content ''`: an empty content is mandatory. Copying the "signed
message" line into `content` reproduces the pakstr bug and the relay ignores the
event.

Then confirm:

```sh
SIGN_WITH='bunker://…' zsp check
```

`proof` must be non-null and `authorized` must be `true`. If `proof` is still
null, check `created_at` on the published event equals the `created_at` the
script printed — the certificate signature covers that number, so any edit
invalidates it.

Verify the signature offline before publishing, if you want certainty:

```sh
apksigner verify --print-certs-pem build/com.routstr.chat.apk \
  | sed -n '/BEGIN CERTIFICATE/,/END CERTIFICATE/p' > /tmp/cert.pem
openssl x509 -in /tmp/cert.pem -pubkey -noout > /tmp/pub.pem
printf '%s' "Verifying at <created_at> until <expiry> that I control the following Nostr public key: 8bf629b3d519a0f8a8390137a445c0eb2f5f2b4a8ed71151de898051e8006f13" \
  | openssl dgst -sha256 -verify /tmp/pub.pem -signature <(echo '<signature>' | base64 -d)
```

That prints `Verified OK` when the proof is good.
