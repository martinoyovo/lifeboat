# Lifeboat

**When the company dies, the product doesn’t.**

Lifeboat is an open standard and a public escrow for the moment a hardware or AI company shuts down. A vendor deposits an encrypted bundle (firmware, signing keys, server code, model weights) with a release plan. Its systems send signed heartbeats. If they stop, or the company declares end of life, a public countdown starts. If nobody stops it, independent trustees publish their pieces of the key, and owners get everything they need to keep the product running.

This repository has two things:

- **The tools** (`packages/`): an escrow server, a trustee node and the `lifeboat` command line for vendors and owners.
- **The demo** (`examples/kestrel-demo/`): a thermostat that loses its vendor and comes back on its owner’s server, with a dashboard. [Read about the demo](examples/kestrel-demo/README.md).

> Status: v0.1, working and tested, not yet audited. Don’t trust it with real keys until the security review on the roadmap is done.

## How it works

1. **Deposit.** The vendor packs the bundle and encrypts it with a fresh key. The key is split with Shamir’s secret sharing (say 3 of 5), each share is sealed to one trustee’s public key, and the key is wiped. The vendor signs a manifest listing every file’s hash, the release plan and a hash commitment for every share, then uploads it all to the escrow.
2. **Custody.** Each trustee picks up its sealed share, checks it against the public commitment, keeps it encrypted at rest and posts a signed receipt. Once every trustee has confirmed, the deposit is *protected*.
3. **Heartbeats.** The vendor sends a signed heartbeat on schedule (daily by default). Escrow downtime never counts against the vendor.
4. **Trigger and countdown.** Two weeks of silence, or a signed end-of-life notice, starts a public countdown (30 days by default). A heartbeat cancels a silence countdown; an end-of-life countdown can’t be cancelled.
5. **Release.** When the countdown ends, each trustee checks the public evidence on its own: the log chain and the escrow’s signature on it, the release entry, that the full countdown ran, and that the vendor really went silent. Then it publishes its share, automatically or after a person approves.
6. **Rescue.** Anyone collects the shares, checks each against its commitment and its trustee’s signature, rebuilds the key, decrypts the bundle and verifies every file against the vendor’s signed manifest.

Every step is written to a hash-chained transparency log, and the escrow signs its head so mirrors can spot a rewritten history.

## Install

You need Node.js 22.13 or newer.

```bash
npm i -g @lifeboat-org/cli            # makers and owners: the lifeboat command
npm i -g @lifeboat-org/trustee        # trustees: the lifeboat-trustee node
npm i -g @lifeboat-org/escrow         # running your own escrow
```

Step-by-step guides are on every escrow's own pages, at `/protect` for makers and `/trustees/join` for trustees.

## Work on it

```bash
git clone https://github.com/martinoyovo/lifeboat && cd lifeboat
npm install && npm run build
npm test                          # 21 tests, including a full multi-process run
```

From inside the repo the commands below also work with `npx` in front, without installing anything.

### See it in a browser

```bash
npm run sandbox                   # one escrow, five trustees, five made-up products
```

Open http://127.0.0.1:7300. The escrow serves its own public pages: every protected device, a live countdown, the trustees and the public log, which your browser checks entry by entry. Each device page has an Atom feed so owners can follow it in any reader. The pages are plain files with no build step and load nothing from other sites. Delete `./sandbox` to start over.

A frozen copy of the sandbox lives in `demo-site/` and is what openlifeboat.org serves, rebuild it with `scripts/static-site.mjs`

### Run an escrow

```bash
npx lifeboat-escrow --port 7300 --data ./escrow-data
```

### Run a trustee

```bash
npx lifeboat-trustee init --id law-clinic --name "University law clinic" --contact keys@example.org
npx lifeboat-trustee serve --escrow http://127.0.0.1:7300            # manual approval by default
npx lifeboat-trustee status                                          # what you hold, what needs you
npx lifeboat-trustee approve <deposit>                               # release a share after checking
```

A trustee needs no open ports. It polls the escrow and keeps a local admin API on 127.0.0.1. Add `--webhook <url>` to get an event when something needs attention. Back up the data folder: losing it loses your shares.

### Protect a product (vendor)

```bash
cd my-product
npx lifeboat init --vendor "Kestrel Labs" --product "Kestrel One" --escrow http://127.0.0.1:7300
npx lifeboat trustees             # pick trustee ids, put them in lifeboat.json
npx lifeboat pack                 # see exactly what goes in the bundle
npx lifeboat deposit              # encrypt, split, seal, upload
npx lifeboat status
npx lifeboat heartbeat --every 1d # or run "lifeboat heartbeat" from cron or CI
```

`lifeboat.json` holds the product, what to include and the release plan:

```json
{
  "product": { "vendor": "Kestrel Labs", "name": "Kestrel One", "kind": "Smart thermostat" },
  "escrow": "https://escrow.example.org",
  "include": [
    { "path": "server", "kind": "server-code" },
    { "path": "firmware", "kind": "firmware" },
    { "path": "keys/firmware-signing-key.pem", "kind": "signing-key" }
  ],
  "release_plan": { "heartbeat_every": "1d", "missed_after": "14d", "countdown": "30d", "end_of_life_notice": true, "licence": "LIFEBOAT-RELEASE-1.0" },
  "custody": { "threshold": 3, "trustees": ["repair-network", "law-clinic", "library", "digital-rights", "auditor"] }
}
```

Running `lifeboat deposit` again files a new deposit that replaces the old one once its trustees confirm. Your vendor key lives in `.lifeboat/vendor-key.json`, or comes from `LIFEBOAT_VENDOR_KEY` in CI. Keep it out of git.

### Rescue a product (owner)

```bash
npx lifeboat status <deposit> --escrow https://escrow.example.org
npx lifeboat rescue <deposit> --escrow https://escrow.example.org --out ./kestrel-one
npx lifeboat log --escrow https://escrow.example.org     # verify the whole log yourself
```

## Architecture

```
  vendor (lifeboat CLI)                      owners (lifeboat CLI)
     │  deposit: signed manifest,                ▲  shares + ciphertext,
     │  ciphertext, sealed shares                │  verified locally
     ▼                                           │
  ┌──────────────────────────── escrow server ───┴──────────────────┐
  │ SQLite state · blob store · trigger clock · transparency log    │
  └───────▲─────────────────────────────▲───────────────────────────┘
          │ poll, receipts, shares      │ heartbeats, end of life
   trustee nodes (each independent)     vendor (cron, CI, or its servers)
```

| Package | What’s inside |
| --- | --- |
| `@lifeboat-org/core` | Canonical JSON and Ed25519 signatures, X25519 sealed boxes, Shamir over GF(256), the LBA1 archive and LBE1 streamed encryption, manifest validation, the log chain |
| `@lifeboat-org/escrow` | HTTP API, SQLite store, streamed bundle upload and download, trigger and countdown clock, signed log heads, trustee registry |
| `@lifeboat-org/trustee` | Custody of sealed shares, encryption at rest, independent evidence checks, manual or automatic release, local admin API, webhooks |
| `@lifeboat-org/cli` | `init`, `trustees`, `pack`, `deposit`, `heartbeat`, `end-of-life`, `status`, `log`, `rescue` |

Bundles are streamed in 1 MiB chunks, so firmware images and model weights never have to fit in memory. Each chunk’s nonce carries its index and a final-chunk flag, so chunks can’t be reordered, dropped or truncated.

The format and API are in [`spec/release-plan.md`](spec/release-plan.md).

## Security model

Lifeboat is built so that no single party can release a bundle early or block a release:

- **The escrow** never holds the key. It stores ciphertext and shares sealed to trustees. If it lies about state, trustees catch it in the signed log.
- **A trustee** holds one share. Fewer than the threshold reveal nothing about the key.
- **The vendor** can’t swap the bundle after depositing: the deposit id is the hash of the signed manifest, and the manifest pins every file and every share.
- **Owners** verify everything themselves: the vendor’s signature, each share’s commitment and trustee signature, the ciphertext hash and every file hash.

What v0.1 doesn’t do yet: run on more than one escrow, release to owners only, prove a bundle is complete before it’s needed (release drills), or ship trustee nodes as Docker images. See the roadmap.

## Roadmap

1. Core and CLI. *Done in v0.1.*
2. Trustee node as a Docker image, with alerts and an approval window.
3. Public product pages (*first pass done*), a “Lifeboat-protected” badge, a web rescue page and screens for makers and trustees.
4. Release drills with a first real vendor, mirrored escrows and an independent security review.

## License

MIT
