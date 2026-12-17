# Lifeboat

**When the company dies, the product doesn’t.**

Lifeboat is an open standard and a public escrow for the moment a hardware or AI company shuts down. A vendor deposits an encrypted bundle (firmware, signing keys, server code, optionally model weights) with a release plan. Its systems send signed heartbeats. If they stop, or the company declares end of life, a public countdown starts. If nobody stops it, independent trustees publish their pieces of the key and owners get everything they need to keep the product running.

This folder is a self-contained demo of the whole loop on one laptop, with a dashboard. The real tools live in [`packages/`](../../packages).

![Lifeboat dashboard: the thermostat revived on a self-hosted server](docs/revived.png)

## Run it

You need Node.js 20 or newer. There is nothing to install: the demo uses only Node’s standard library.

```bash
cd examples/kestrel-demo
node lifeboat.js
```

Or from the repo root: `npm run demo`.

Then open **http://localhost:4400** (on macOS it opens by itself). `Ctrl+C` stops every process.

| Variable | Default | What it does |
| --- | --- | --- |
| `LIFEBOAT_COUNTDOWN` | `30` | Seconds between the trigger and the release |
| `LIFEBOAT_MISSED_AFTER` | `5` | Seconds of heartbeat silence before the countdown starts |
| `LIFEBOAT_OFFLINE` | `E` | Trustees that are offline at start (comma separated, empty for none) |
| `LIFEBOAT_PORT` | `4400` | Dashboard port; the other services use the next ports up |

`npm test` runs the Shamir tests and a full end-to-end run against real processes (about 20 seconds).

## The story the demo tells

1. **Operating.** Kestrel Labs (a fictional company) sells the Kestrel One smart thermostat. Like many real devices, it does nothing without its vendor’s cloud. At launch, Kestrel deposited a rescue bundle with Lifeboat. Its cloud sends a signed heartbeat every second.
2. **Vendor silent.** Press *Shut Kestrel down*. The process is killed with no warning, like a company that just stops paying its hosting bill. The thermostat locks itself within seconds and stops heating. The hardware is fine.
3. **Public countdown.** Lifeboat notices the silence and starts a countdown that everyone can see in the transparency log. If Kestrel checks back in (*Bring Kestrel back*), the countdown is cancelled. An *end of life* notice signed by the vendor starts the countdown at once and can’t be cancelled by heartbeats.
4. **Trustees release.** When the countdown ends, each trustee checks the evidence on its own and publishes its key share. Trustee E is offline, and it doesn’t matter: any 3 of 5 shares rebuild the key. Click a trustee to take it offline or bring it back.
5. **Bundle decrypted.** The owner’s rescue kit collects the shares, checks each against the commitment Kestrel published at deposit time, rebuilds the key, decrypts the bundle and verifies every file against Kestrel’s signed manifest.
6. **Device revived.** The owner runs Kestrel’s own server code from the bundle, signs a firmware update with Kestrel’s released signing key, and installs it. The thermostat verifies the signature, reboots, connects to the owner’s server and heats again.

*Try it without Lifeboat* shows why the escrow matters: firmware signed by anyone else is rejected by the device.

## Architecture

Every party is a separate process talking HTTP, as they would be in real life.

```
                    ┌────────────────────────────┐
                    │  Dashboard / launcher :4400│  starts everything, drives the story
                    └──────────────┬─────────────┘
                                   │
  ┌──────────────────┐  signed     ▼                 ┌───────────────────────────┐
  │ Kestrel Cloud    │ heartbeats ┌─────────────────┐│ Trustees A to E :4411-4415  │
  │ (vendor) :4402   │──────────▶ │ Lifeboat escrow │◀┤ each holds 1 key share,   │
  └────────▲─────────┘            │      :4401      │ │ checks evidence, publishes│
           │ sync every 1s        │ bundle, plan,   │ └───────────────────────────┘
  ┌────────┴─────────┐            │ countdown, log  │
  │ Kestrel One      │            └────────▲────────┘
  │ thermostat :4403 │                     │ shares + ciphertext
  └────────▲─────────┘            ┌────────┴────────┐
           │ signed firmware      │ Owner rescue kit│──▶ runs the released server
           └──────────────────────│ (owner/rescue.js)    code as :4404 (self-hosted)
                                  └─────────────────┘
```

| Part | File | Role |
| --- | --- | --- |
| Escrow | `services/escrow.js` | Stores deposits, verifies heartbeats, runs triggers and the countdown, collects shares, keeps the hash-chained transparency log. Never sees the key. |
| Trustee | `services/trustee.js` | Generates its own identity key, holds one share, and before releasing checks the log chain, the public release, that the full countdown ran, and that the vendor really went silent. |
| Vendor cloud | `vendor/cloud.js` | The product backend. The same file is in the bundle, so owners can run it. The heartbeat agent only runs with the vendor’s private identity key, which is never escrowed. |
| Deposit tool | `vendor/deposit.js` | Packs the bundle, encrypts it, splits the key 3-of-5, publishes hash commitments for every share, files the signed manifest, hands each trustee its share, then forgets the key. |
| Device | `services/device.js` | A cloud-tethered thermostat. Locks after 3 failed syncs. Only installs firmware signed by the key burned in at the factory. |
| Rescue kit | `owner/rescue.js` | Verifies and combines shares, decrypts, verifies files, signs new firmware. Also a CLI: `node owner/rescue.js recover`, then `flash <url>`. |
| Crypto | `lib/shamir.js`, `lib/crypto.js` | Shamir secret sharing over GF(256), Ed25519, AES-256-GCM, SHA-256. All from `node:crypto`. |

### Sequence

```mermaid
sequenceDiagram
  participant V as Vendor
  participant E as Escrow
  participant T as Trustees (5)
  participant O as Owner
  participant D as Device
  V->>E: signed manifest + encrypted bundle
  V->>T: one key share each (checked against public commitments)
  loop every second
    V->>E: signed heartbeat
  end
  Note over V: vendor shuts down
  E->>E: silence > 5 s: COUNTDOWN_STARTED (logged)
  E->>E: countdown ends: RELEASE_AUTHORISED (logged)
  T->>E: verify evidence, publish signed share
  O->>E: fetch ≥3 shares + ciphertext
  O->>O: combine, decrypt, verify every file
  O->>O: run released server code
  O->>D: firmware signed with the released key
  D->>O: syncs with the owner's server
```

## What is real and what is simplified

Real, not mocked: the Ed25519 signatures on deposits, heartbeats, shares and firmware; AES-256-GCM encryption; 3-of-5 Shamir splitting (any two shares reveal nothing); per-share hash commitments; the hash-chained log; trustees re-checking the evidence; the device refusing unsigned firmware; and the self-hosted server being the actual code from the decrypted bundle.

Simplified for a laptop demo:

- Time is compressed. A real plan would use weeks for the countdown and days for the trigger.
- Everything runs on localhost over plain HTTP. In production shares would be encrypted to each trustee’s key in transit and at rest.
- One escrow server. In production the ciphertext and log would be mirrored by several independent operators.
- Release is public. The format also allows owner-only releases, where shares are encrypted to registered owners.
- Trustees decide automatically. Real trustees would add human review and, for bankruptcy, legal documents.
- A vendor could deposit an incomplete bundle. Release drills and reproducible builds (on the roadmap) are how a real deployment catches that.

## Release plan format (draft v0.1)

The deposit manifest is the heart of the standard. See [`spec/release-plan.md`](../../spec/release-plan.md) for the fields, the state machine and the API.

## Recording the demo

See [`RECORDING.md`](RECORDING.md) for a two-minute script.

## License

MIT
