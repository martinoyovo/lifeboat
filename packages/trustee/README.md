# @lifeboat-org/trustee

The `lifeboat-trustee` node. It holds sealed pieces of makers' keys, checks the public evidence on its own and publishes its piece when a countdown ends.

```bash
npm i -g @lifeboat-org/trustee      # Node.js 22.13 or newer
lifeboat-trustee init --id your-group --name "Your group" --contact keys@example.org
lifeboat-trustee serve --escrow https://escrow.example.org --mode manual
```

Back up the data folder (`./trustee-data`): losing it loses your pieces.

Full guide and source: https://github.com/martinoyovo/lifeboat
