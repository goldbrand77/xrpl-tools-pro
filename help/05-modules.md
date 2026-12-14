---
title: Modules
description: Extra tools that run on top of {{app}}, such as airdrops and NFT tools.
group: Using the app
---

The core of {{app}} is wallet login, sending and receiving. **Modules** add more tools on top: Airdrop, Account Control, NFT Creator, NFT Marketplace, IOU DEX and IOU Launchpad are planned.

## Where modules come from

Modules are listed by a **registry hub**. The hub signs the list with its key, and this site checks that signature before showing it. A list that is changed on the way, or comes from somewhere else, is refused.

## What you can do today

This release shows which modules exist and which are coming soon. Installing and using modules comes in a later release. Admins see the list under **Admin → Modules**.

## For admins

- **Admin → Modules** shows the current list, when it was fetched and which key signed it. **Refresh now** fetches it again.
- **Admin → Settings → Modules** sets the registry URL and its public key. Change them only if you run your own hub.
- If the hub can't be reached, the last verified list stays in place and a notice tells you why.
