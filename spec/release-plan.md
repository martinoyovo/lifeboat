# Lifeboat release plan, draft v0.1

Status: working draft that the demo implements. Field names and the API will change as vendors, trustees, repair groups and lawyers review it.

## Deposit manifest

A vendor signs the manifest with its identity key (Ed25519, over canonical JSON with sorted keys) and files it with the encrypted bundle.

```jsonc
{
  "lifeboat": "0.1",
  "product":  { "vendor": "Kestrel Labs", "name": "Kestrel One", "kind": "Smart thermostat", "models": ["K1"] },
  "vendor":   { "name": "Kestrel Labs", "public_key": "<PEM>", "fingerprint": "76f9:fd59:1ea3:cc84" },

  // What owners will receive. Paths and hashes are public; contents are not.
  "contents": [
    { "path": "server/kestrel-cloud.mjs",          "kind": "server-code", "size": 5717, "sha256": "…" },
    { "path": "firmware/firmware-signing-key.pem", "kind": "signing-key", "size": 119,  "sha256": "…" }
  ],
  "bundle": { "cipher": "AES-256-GCM", "size": 10450, "sha256": "<hash of the ciphertext>" },

  "release_plan": {
    "heartbeat_every_seconds": 1,      // real deployments: hours
    "missed_after_seconds": 5,         // real deployments: days
    "end_of_life_notice": true,        // vendor may trigger the countdown itself
    "countdown_seconds": 30,           // real deployments: weeks
    "release_to": "public",            // or "owners"
    "licence": "LIFEBOAT-RELEASE-1.0"
  },

  "custody": {
    "scheme": "shamir-gf256",
    "threshold": 3,
    "trustees": [
      { "id": "A", "name": "Community repair network", "public_key": "<PEM>", "share_x": 1, "share_sha256": "<commitment>" }
    ]
  },
  "deposited_at": "2026-12-17T21:59:55Z"
}
```

`share_sha256` lets everyone check, at release time, that each published share is the one the vendor handed out, so a trustee can’t publish garbage and the vendor can’t later claim a share was wrong.

## States

```
ACTIVE ──(no valid heartbeat for missed_after_seconds)──▶ COUNTDOWN ──(countdown_seconds pass)──▶ RELEASED
   ▲                                                         │
   └──────────(valid heartbeat, if triggered by silence)─────┘
ACTIVE ──(signed end-of-life notice)──▶ COUNTDOWN (heartbeats no longer cancel it)
```

Every transition is appended to a hash-chained transparency log: `hash = sha256(prev_hash + canonical({seq, at, type, data}))`. Entry types: `DEPOSITED`, `COUNTDOWN_STARTED`, `COUNTDOWN_CANCELLED`, `RELEASE_AUTHORISED`, `SHARE_PUBLISHED`, `THRESHOLD_MET`.

## Trustee duties

Before publishing its share, a trustee independently checks that:

1. the transparency log chain is intact;
2. the escrow recorded `RELEASE_AUTHORISED` for this deposit;
3. the full countdown elapsed between `COUNTDOWN_STARTED` and the release;
4. for a silence trigger, the last vendor heartbeat is validly signed and older than the countdown start; for an end-of-life trigger, the notice is signed by the vendor.

It then publishes `{deposit, trustee, share}` signed with its own identity key.

## Escrow API

| Method | Path | Who |
| --- | --- | --- |
| `POST` | `/v1/deposits` | Vendor: `{manifest, ciphertext_b64, signature}` |
| `GET` | `/v1/deposits/:id` | Anyone: state, countdown, published shares |
| `GET` | `/v1/deposits/:id/bundle` | Anyone: the ciphertext (public from day one) |
| `POST` | `/v1/deposits/:id/heartbeat` | Vendor: `{payload: {deposit, seq, ts}, signature}` |
| `POST` | `/v1/deposits/:id/end-of-life` | Vendor: `{payload: {deposit, ts, note}, signature}` |
| `POST` | `/v1/deposits/:id/shares` | Trustee, after release: `{trustee, share, signature}` |
| `GET` | `/v1/deposits/:id/shares` | Anyone, after release |
| `GET` | `/v1/deposits/:id/evidence` | Trustees: last heartbeat, countdown, log entries |
| `GET` | `/v1/log?since=n` | Anyone: the transparency log |

## Open questions

- Owner-only release: encrypt shares to an owner registry, or to a key printed on the device?
- How trustees are chosen, rotated and paid, and what happens when one disappears.
- Licence templates that make a release legally usable in the major jurisdictions.
- Proving a bundle is complete before it’s needed: scheduled release drills, reproducible builds.
- Model weights: size, licences, and partial releases (weights without training data).
