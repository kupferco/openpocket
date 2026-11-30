---
title: Vercel
summary: Make a token so OpenPocket can put previews and your live app online.
provider: Vercel
more: https://vercel.com/docs/accounts/access-tokens#create-an-access-token
---
Vercel hosts your project. Each project gets its own free `*.vercel.app` address. The free Hobby plan is for non-commercial use, and the account is yours, not OpenPocket's.

1. Go to [vercel.com/signup](https://vercel.com/signup) and sign up with GitHub.
2. Open [Account Settings, Tokens](https://vercel.com/account/settings/tokens).
3. Press **Create**, name it "OpenPocket", choose the team that will own your projects, and set the expiry to 90 days.
4. Copy the token. It is shown only once.
5. Back in OpenPocket, paste it into the **Paste token** field in the Vercel card, press **Save**, then **Allow**.

**Check it worked:** OpenPocket shows your Vercel team and says hosting is connected.

**If it did not work**

- "Token not valid": make a new one and paste it without spaces.
- Your team is not listed: the token was scoped to another team. Make a new token for the right team.
