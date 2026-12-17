# Lifeboat release plan and escrow protocol, v0.1

Status: draft. This is what the code in `packages/` implements. It will change as vendors, trustees, repair groups and lawyers review it.

## Conventions

- **Signatures** are Ed25519 over *canonical JSON*: object keys sorted, no whitespace, `undefined` dropped.
- **Public keys** are the raw 32 bytes, base64. Every party has a signing key (Ed25519) and an encryption key (X25519).
- **Sealed boxes**: ephemeral X25519, HKDF-SHA256 (`info = "lifeboat/seal/v1"`, `salt = epk || recipient`), AES-256-GCM with associated data. Shape: `{ "v": 1, "epk", "iv", "ct" }`.
- **Fingerprints** are the first 16 hex digits of SHA-256 over the raw public key, grouped by four (`76f9:fd59:1ea3:cc84`).
- **Durations** are whole seconds.

## Bundle

Two layers, both streamed:

1. **LBA1 archive**: `"LBA1"`, a 4-byte big-endian header length, a JSON header `{ "files": [{ path, size, sha256, kind }] }`, then each file’s bytes in header order. Paths are relative, use `/`, and never contain `..`.
2. **LBE1 encryption**: a 15-byte header (`"LBE1"`, 4-byte chunk size, 7-byte random nonce prefix), then chunks of `chunk_size` plaintext bytes, each AES-256-GCM sealed with nonce `prefix(7) || index(4, big-endian) || last(1)` and the header as associated data. The final chunk has `last = 1`, so dropped or truncated chunks fail to decrypt.

## Deposit manifest

```jsonc
{
  "lifeboat": "0.1",
  "product":  { "vendor": "Kestrel Labs", "name": "Kestrel One", "kind": "Smart thermostat" },
  "vendor":   { "name": "Kestrel Labs", "sign_key": "<base64>", "fingerprint": "ba49:a666:59aa:14c6", "contact": "security@kestrel.example" },
  "contents": [
    { "path": "firmware/k1.bin",               "size": 3000000, "sha256": "…", "kind": "firmware" },
    { "path": "keys/firmware-signing-key.pem", "size": 119,     "sha256": "…", "kind": "signing-key" }
  ],
  "bundle": { "format": "LBA1+LBE1", "size": 3000245, "sha256": "<sha256 of the ciphertext>" },
  "release_plan": {
    "heartbeat_every_seconds": 86400,
    "missed_after_seconds": 1209600,
    "end_of_life_notice": true,
    "countdown_seconds": 2592000,
    "release_to": "public",
    "licence": "LIFEBOAT-RELEASE-1.0"
  },
  "custody": {
    "scheme": "shamir-gf256",
    "threshold": 3,
    "trustees": [
      { "id": "law-clinic", "name": "University law clinic", "sign_key": "…", "enc_key": "…", "share_x": 1, "share_sha256": "…" }
    ]
  },
  "deposited_at": "2026-12-17T22:31:39Z",
  "supersedes": "<previous deposit id, optional>"
}
```

- The **deposit id** is the first 16 hex digits of SHA-256 over the canonical manifest. Nobody can change a manifest without changing its id.
- A **share** travels as text, `"<x>-<hex>"`. `share_sha256` is the hash of that text. It lets anyone check a published share without trusting the trustee or the escrow.
- Each trustee’s share is sent as a sealed box to its `enc_key`, with associated data `lifeboat/share/v1|<bundle sha256>|<trustee id>`.

## States

```
AWAITING_BUNDLE → AWAITING_CUSTODY → PROTECTED ⇄ COUNTDOWN → RELEASED
                                          └──────────────→ SUPERSEDED
```

| From | To | When |
| --- | --- | --- |
| AWAITING_BUNDLE | AWAITING_CUSTODY | The ciphertext arrives and matches `bundle.size` and `bundle.sha256` |
| AWAITING_CUSTODY | PROTECTED | Every trustee has posted a signed custody receipt |
| PROTECTED | COUNTDOWN | No valid heartbeat for `missed_after_seconds`, or a signed end-of-life notice |
| COUNTDOWN | PROTECTED | A valid heartbeat arrives, only if the countdown was started by silence |
| COUNTDOWN | RELEASED | `countdown_seconds` pass |
| PROTECTED or COUNTDOWN | SUPERSEDED | A newer deposit from the same vendor key names this one in `supersedes` and becomes PROTECTED |

Silence is measured from the latest of: the last heartbeat, protection, and the escrow’s own start. Escrow downtime never counts against a vendor.

## Signed messages

| Message | Signed by | Body |
| --- | --- | --- |
| Deposit | vendor | the manifest |
| Heartbeat | vendor | `{ deposit, seq, ts }`, `seq` strictly increasing, `ts` within 5 minutes |
| End of life | vendor | `{ type: "end-of-life", deposit, ts, note }` |
| Custody receipt | trustee | `{ deposit, trustee, share_sha256 }` |
| Share | trustee | `{ deposit, trustee, share }` |
| Trustee registration | trustee | `{ id, name, sign_key, enc_key, contact? }` |
| Log head | escrow | `{ size, head, at }` |

## Transparency log

Each entry is `{ seq, at, type, data, prev, hash }` with `hash = sha256(prev + canonical({ seq, at, type, data }))` and `prev` of entry 0 being 64 zeros. Types: `TRUSTEE_REGISTERED`, `DEPOSITED`, `CUSTODY_CONFIRMED`, `PROTECTED`, `COUNTDOWN_STARTED`, `COUNTDOWN_CANCELLED`, `RELEASE_AUTHORISED`, `SHARE_PUBLISHED`, `THRESHOLD_MET`, `SUPERSEDED`.

## Trustee duties

Before publishing a share, a trustee checks on its own that:

1. the log chain is intact and its head is signed by the escrow key the trustee pinned on first contact;
2. the log records `RELEASE_AUTHORISED` for the deposit;
3. at least `countdown_seconds` passed between `COUNTDOWN_STARTED` and the release;
4. for a silence trigger, the last heartbeat is validly signed and older than the countdown’s start; for end of life, the plan allows it and the log records it.

In manual mode, a person must also approve.

## Escrow API

| Method | Path | Who | Body or result |
| --- | --- | --- | --- |
| GET | `/v1/identity` | anyone | the escrow’s signing key |
| GET, POST | `/v1/trustees` | anyone, trustee | registry; POST `{ identity, signature }` |
| POST | `/v1/deposits` | vendor | `{ manifest, signature, sealed_shares: [{ trustee, sealed }] }` |
| PUT | `/v1/deposits/:id/bundle` | vendor | the ciphertext, `application/octet-stream` |
| GET | `/v1/deposits?trustee=&vendor=` | anyone | deposits, filtered |
| GET | `/v1/deposits/:id` | anyone | state, custody, heartbeats, countdown, shares published |
| GET | `/v1/deposits/:id/bundle` | anyone | the ciphertext (public from day one) |
| GET | `/v1/deposits/:id/sealed-shares/:trustee` | anyone | that trustee’s sealed share |
| POST | `/v1/deposits/:id/custody` | trustee | `{ trustee, receipt, signature }` |
| POST | `/v1/deposits/:id/heartbeat` | vendor | `{ payload, signature }` |
| POST | `/v1/deposits/:id/end-of-life` | vendor | `{ payload, signature }` |
| POST, GET | `/v1/deposits/:id/shares` | trustee, anyone | after release only |
| GET | `/v1/deposits/:id/evidence` | anyone | last heartbeat, countdown, log |
| GET | `/v1/log?since=&limit=` | anyone | entries and a signed head |

## Open questions

- Owners-only release: shares sealed to an owner registry, or to a key printed on each device?
- Mirrored escrows: how mirrors agree on one log and one clock.
- How trustees are chosen, rotated and funded, and what happens when one disappears.
- Licence templates that make a release legally usable in the main jurisdictions.
- Release drills: proving a bundle builds and works before it’s ever needed.
