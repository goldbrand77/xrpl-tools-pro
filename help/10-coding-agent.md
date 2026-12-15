---
title: Coding Agent and Builder
description: Build your own pages with Claude Code or Codex, check them and publish them.
group: For admins
admin: true
---

The **Coding Agent** builds pages for your site from a description: a welcome page for your community, a gallery, a small calculator. It works on a **draft**. Nothing goes online until you publish it.

## Set it up

1. **Admin → Modules → Coding Agent:** read how it works and activate it. The server downloads the agents and starts the agent service. This takes a minute or two.
2. **Admin → Settings → Coding agent:** choose the agent and connect it, as described below. With both connected you can also choose for every task in the Builder.

| Agent | What you need | Who bills it |
| --- | --- | --- |
| **Claude Code** | an API key from Anthropic | Anthropic, for what you use |
| **Codex** | an active ChatGPT plan | nobody extra: tasks count towards the usage of your plan |

The module itself is free. Each task stops at the time limit you set; tasks with Claude Code also stop at your spending limit.

### Claude Code

1. Create an **API key** in the [Anthropic Console](https://console.anthropic.com). Use a key only for this site and set a monthly spending limit for it there. Claude subscriptions (Pro, Max) can't be used here.
2. Paste the key in the settings, save, then choose **Test saved key**. The test costs nothing.

### Codex with your ChatGPT plan

1. Choose **Continue with ChatGPT**. Sign in at OpenAI and allow the use of your plan.
2. If this site runs on a server, the last page shows an error such as "can't connect to 127.0.0.1". That is expected, the sign-in worked. Copy the **whole address** from the address bar, paste it under **The last page does not open?** and choose **Connect**. The address works once and only for you. Don't send it to anyone.
3. Choose a model, or keep **Standard**, and save.

In the [ChatGPT settings](https://chatgpt.com/settings/usage) you see the usage and can set a weekly limit for this app. When a limit is reached, the task stops and tells you so. Not every plan and region can use this; OpenAI decides that.

## Build a page

Open **Admin → Builder**.

1. **Upload files** the agent should use, for example your logo.
2. Describe the task and choose **Start**. Say who the page is for, what it should contain and which texts and facts to use. The log shows what the agent does; **Stop** ends it at once.
3. Look at the **preview**. Under **Files**, **Show changes** shows every changed line.
4. Want something different? Describe the change as the next task. **Undo the last step** puts the draft back to how it was before.

Check facts, names and numbers yourself. An agent can make mistakes.

## Publish and undo

**Publish** puts the draft online under [/p/](/p/) and adds it to the site menu. The name of the menu entry is in the settings.

Every publish is kept as a version (the last 20). Under **Published versions** you can put an older one back online or take your pages offline. **Back to the online version** resets the draft to what is online.

## Many files

In the list of files you can search, show only images, changed files or files that no page uses, tick several and remove them together. **Start over** empties the whole draft; visitors still see the online version. **Undo the last step** brings removed files back until you change something else.

Password fields and form fields that ask for a seed or secret key can't be published. Visitors log in with their wallet, never on a page.

## What pages can do

Pages can use styles, scripts, images, audio and video from your draft. They are shown inside the site's layout, with its menu, Help and footer. They run isolated, so they can't:

- see who is logged in, act as a user or reach a wallet
- load anything from other websites or send data anywhere
- remember anything in the browser

## How it is kept safe

The agent runs as its own system user in a sandbox. It sees only the draft, not the server's settings, the database or other files. It has no command line and reaches only the provider of the agent you use, through a gateway that adds your key or login outside the sandbox. Your task and the files in the draft are sent to Anthropic (Claude Code) or OpenAI (Codex), so don't put secrets or personal data into them. Your key and your ChatGPT login are stored encrypted on your server.

Starting, stopping, uploading and publishing are recorded in the audit log.

## Switch it off

**Admin → Modules → Coding Agent → Deactivate** stops the service and takes your pages offline. Drafts and versions are kept and come back when you activate it again. Tick **Delete all page data** to delete them for good, together with the menu, design and logo. To revoke the API key, clear it in the settings and delete it in the Anthropic Console. To end the ChatGPT login, choose **Disconnect** in the settings.
