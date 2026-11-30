---
title: Claude (Anthropic) API key
summary: Make an API key at console.anthropic.com so Claude can do the work.
provider: Anthropic
more: https://platform.claude.com/docs/en/get-started
---
You bring your own key, so you pay Anthropic directly for what your tasks use. OpenPocket stores the key only as a secret in your own project, never in its database.

1. Go to [console.anthropic.com](https://console.anthropic.com) and sign in or create an account.
2. Open **Billing** and add a few dollars of credit. A key with no credit fails.
3. In **Billing** or **Limits**, set a **monthly spend limit** so a long task can never cost more than you expect.
4. Open **API Keys**, press **Create Key**, name it "OpenPocket" and copy it. It is shown only once.
5. Paste it into OpenPocket and press **Save key**.

Use a normal API key, which starts with `sk-ant-`. A Claude subscription token is refused.

**Check it worked:** OpenPocket says the key ending in your last four characters works.

**If it did not work**

- "Key not valid": copy it again without spaces, or make a new one.
- "Credit balance too low": add credit in Billing, then save again.
