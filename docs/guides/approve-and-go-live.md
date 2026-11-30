---
title: Approve and go live
summary: Check the preview, approve it and put it online.
---
After every task you get a preview link. Nothing goes live until you say so.

1. Open the preview link on the task and look at the change. Previews use test data, never your real data.
2. If it is not right, write what to change and send it back. Otherwise press **Deploy to prod**.
3. Choose **Deploy now**. Approving merges the change into your main branch and publishes it.
4. If asked for a four-digit code, enter it. It proves it is really you.
5. Wait a minute while the site is published.

**Check it worked:** the task says **Live** and shows the link to your running app.

**If it did not work**

- "Checks are failing": send it back to fix, then approve again.
- It stays on "Deploying": open the task and press **Find out what failed**.
