---
title: Modules
description: Extra tools that run on top of {{app}}, how to install them, and what they may do.
group: Using the app
---

The core of {{app}} is wallet login, sending and receiving. **Modules** add more tools on top. Some are included, others come from the module hub.

## Included modules

Some modules ship with {{app}} itself. They are listed under **Admin → Modules → Included with {{app}}** and stay off until an admin activates them.

- **Coding Agent** (free): build your own pages, images and small tools with Claude Code or Codex. The agent runs in a sandbox on the server and changes only a draft; nothing goes live until an admin publishes it. Open the module to read how it is kept safe, what it needs and who bills the usage, then tick the confirmation and click **Activate**. The server starts the agent within a minute. **Deactivate** stops it; drafts and published pages are kept.
- **Website Builder** (free, needs the Coding Agent): pages from ready-made blocks, your own design, logo and menu, and your own start page. You find it in the admin menu under **Website**. See [Website Builder](/help/website-builder).

## Modules from the hub

Some modules are not part of {{app}} and are installed when you want them. The first one is **Account Controller** (free). It adds the tab **Controller** to **My Account**, where users see what the XRP Ledger stores about their account: the locked reserve, trust lines, offers and settings. They can remove empty trust lines and old offers and get the locked XRP back.

Airdrop, NFT Creator, NFT Marketplace, IOU DEX and IOU Launchpad are planned.

### Where a module appears

- Modules that work with a user's own account are a tab in **My Account**, next to Send and Receive.
- Bigger modules with several pages have their own entry in the main menu.
- The module's page under **Admin → Modules** says which one it is. If a tab can't be loaded, the rest of My Account still works.

### Install one

1. Open **Admin → Modules** and choose **Install** on the module.
2. Read what the module may do, tick the box and click **Install**.
3. The server starts within a minute and restarts the site for a few seconds. The page updates by itself.

### Update, go back, remove

- A new version shows as **update** on the module. It is never installed without you.
- If a version doesn't start, the server brings the previous one back by itself and tells you why.
- **Go back** returns to the version before.
- **Switch off** hides the module and keeps it installed.
- **Remove** deletes the program. What the module stored is kept for the next install, unless you tick **Also delete its data and settings**.

## How it is kept safe

- Every module is signed by its makers. Your server checks the signature before it installs anything, and refuses packages that were changed or come from somebody else. The key for this signature is not on the hub.
- The site can't write or change module files. Only the server's updater can.
- A module can only prepare the kinds of changes listed on its page, such as removing an empty trust line. It can't ask for payments, for keys or for the deletion of an account.
- Before anything is signed, {{app}} itself says in one sentence what will happen. You sign every change in your own wallet, one at a time.

> Modules run inside the site, with its rights. Install only what you need.

## For admins

- **Admin → Modules** shows the current list, when it was fetched and which key signed it. **Refresh now** fetches it again.
- **Admin → Settings → Module hub** sets the address of the hub and its public key. Change them only if you run your own hub.
- If the hub can't be reached, the last checked list stays in place. Installed modules keep working.
- **Admin → Audit log** lists what users signed through modules, with the result.
