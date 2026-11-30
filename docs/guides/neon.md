---
title: Neon database
summary: Make an API key so OpenPocket can give each preview its own database.
provider: Neon
more: https://neon.com/docs/manage/api-keys
---
Only needed when a task changes your database. OpenPocket never touches your live data for a preview.

1. Go to [console.neon.tech](https://console.neon.tech) and sign in or create an account.
2. Open **Account settings**, then **API keys**.
3. Press **Create new API key**, name it "OpenPocket" and copy it. It is shown only once.
4. Paste it into OpenPocket and press **Connect**.

**Check it worked:** OpenPocket shows the project with the branches `main`, `preview-seed` and `staging`.

**If it did not work**

- "Key not valid": make a new personal key and paste it without spaces.
- No project listed: create a Neon project first, then connect again.
