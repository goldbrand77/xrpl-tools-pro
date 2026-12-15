---
title: Modules
description: Extra tools that run on top of {{app}}, such as airdrops and NFT tools.
group: Using the app
---

The core of {{app}} is wallet login, sending and receiving. **Modules** add more tools on top: Airdrop, Account Control, NFT Creator, NFT Marketplace, IOU DEX and IOU Launchpad are planned.

## Included modules

Some modules ship with {{app}} itself. They are listed under **Admin → Modules → Included with {{app}}** and stay off until an admin activates them.

- **Coding Agent** (free): build your own pages, images and small tools with Claude Code or Codex. The agent runs in a sandbox on the server and changes only a draft; nothing goes live until an admin publishes it. Open the module to read how it is kept safe, what it needs and who bills the usage, then tick the confirmation and click **Activate**. The server starts the agent within a minute. **Deactivate** stops it; drafts and published pages are kept.
- **Website Builder** (free, needs the Coding Agent): pages from ready-made blocks, your own design, logo and menu, and your own start page. You find it in the admin menu under **Website**. See [Website Builder](/help/website-builder).

## Where modules come from

Modules are listed by a **registry hub**. The hub signs the list with its key, and this site checks that signature before showing it. A list that is changed on the way, or comes from somewhere else, is refused.

## What you can do today

The **Coding Agent** and the **Website Builder** are included with the stack and free. An admin switches them on under **Admin → Modules**.

Modules from the registry hub are listed with their status. Installing those comes in a later release.

## For admins

- **Admin → Modules** shows the current list, when it was fetched and which key signed it. **Refresh now** fetches it again.
- **Admin → Settings → Module hub** sets the registry URL and its public key. Change them only if you run your own hub.
- If the hub can't be reached, the last verified list stays in place and a notice tells you why.
