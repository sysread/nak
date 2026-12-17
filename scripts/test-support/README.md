# Test-support fakes

Stubs that let the pCloud backup flows run END TO END on this machine
with no pCloud account, no OAuth, and no real age key. They are NOT
real binaries and never touch the network; they exist to (a) pin the
rclone/age CLI contract nak's scripts depend on and (b) serve as the
"stub the remote parts" half of the local round-trip test. The real
OAuth + upload + crypto path is Jeff's acceptance test after landing.

| Fake | Stands in for | Behavior |
| --- | --- | --- |
| `fake-rclone.mjs` | `rclone` | Serves the local directory `$FAKE_RCLONE_ROOT` as if it were the cloud drive. Implements exactly the commands nak uses: listremotes, about, lsjson, copyto, copy, mkdir, rcat, deletefile. |
| `fake-age.mjs` | `age` | Copy-through "encryption" (ciphertext == plaintext). Accepts the exact flags nak passes. |
| `fake-age-keygen.mjs` | `age-keygen` | Writes a clearly-marked FAKE key file (`AGE-SECRET-KEY-FAKE-NOT-REAL-...`) in the real key-file shape, so the recipient parser has something to read. |

## Usage

The scripts pick their binaries from env (see scripts/lib/rclone.mjs
and scripts/lib/age.mjs), so no PATH games are needed:

```sh
mkdir -p /tmp/fake-drive /tmp/fake-keys

# --auth against the fake (exercises verify logic end to end):
FAKE_RCLONE_ROOT=/tmp/fake-drive \
NAK_RCLONE_BIN="$PWD/scripts/test-support/fake-rclone.mjs" \
NAK_AGE_BIN="$PWD/scripts/test-support/fake-age.mjs" \
NAK_AGE_KEYGEN_BIN="$PWD/scripts/test-support/fake-age-keygen.mjs" \
NAK_AGE_KEY_FILE=/tmp/fake-keys/test-key.txt \
  mise run backup --auth

# --push: real local backup, stubbed encrypt + upload (the archive
# lands in /tmp/fake-drive/nak-backups/):
FAKE_RCLONE_ROOT=/tmp/fake-drive \
NAK_RCLONE_BIN="$PWD/scripts/test-support/fake-rclone.mjs" \
NAK_AGE_BIN="$PWD/scripts/test-support/fake-age.mjs" \
NAK_AGE_KEY_FILE=/tmp/fake-keys/test-key.txt \
NAK_AGE_RECIPIENT=age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq \
  NAK_TARGET=local mise run backup --push

# restore from the fake remote (picker path without interaction):
NAK_BACKUP_SOURCE=pcloud NAK_BACKUP=<archive-name> \
FAKE_RCLONE_ROOT=/tmp/fake-drive \
NAK_RCLONE_BIN="$PWD/scripts/test-support/fake-rclone.mjs" \
NAK_AGE_BIN="$PWD/scripts/test-support/fake-age.mjs" \
NAK_AGE_KEY_FILE=/tmp/fake-keys/test-key.txt \
  mise run restore
```

Note the fake key/recipient pair is public test fixture data, not a
secret. Never point a fake at real key material, and never point a
real `rclone` at `FAKE_RCLONE_ROOT`.
