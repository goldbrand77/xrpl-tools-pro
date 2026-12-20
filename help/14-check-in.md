---
title: Daily check-in
description: What your installation tells the module hub, why, and how to switch it off.
group: Run your own install
---

Once a day, {{app}} sends a short message to the module hub. It says that your installation exists, which version it runs and which modules are active. With it, the makers of the software see which versions are in use and which modules matter.

You can switch it off at any time. Your site keeps working.

## What is sent

| Sent | Example |
| --- | --- |
| A number for your installation | `3f9c…`, made on your server |
| Address of your site | `https://tools.example.com` |
| Version of the software | `0.5.2` |
| Operating system and Node.js version | `Ubuntu 24.04`, `24.1.0` |
| Modules, their version and whether they are active | `account-controller 1.0.0: active` |
| Time of the message | |

The hub also sees the IP address of your server, as with every connection on the internet.

Admins see the exact message under **Admin → Settings → Module hub**: open **What is sent?** below **Daily check-in**.

## What is never sent

- wallets, users, admins, balances and payments
- support messages, your pages and what you ask the Coding Agent
- passwords, keys and settings

Your visitors' browsers never contact the hub.

## The XRP price

While the check-in is on, your server also gets the XRP price from the hub, at most once a minute and only while somebody looks at it. Nothing about your site or its visitors is sent with it. With the check-in off, your server reads the price from its own XRPL node and shows no change in 24 hours.

## How long it is kept

- The IP address is deleted 90 days after the last message.
- Everything else is deleted after 12 months without a message.

## Switch it off

1. Open **Admin → Settings → Module hub**.
2. Untick **Daily check-in** and choose **Save**.

From then on nothing is sent. You can also decide it during the installation, with the option `--no-checkin`, or in the setup wizard.

> Paid modules will need the check-in, because the hub checks their licence with it. All free modules work without it.

## Servers that were installed before

If your server ran before this function existed, the first message is sent seven days after the update at the earliest, and only if you leave it switched on. You can switch it off under **Admin → Settings → Module hub** before then.

## Is it safe?

Your server signs every message with its own key, so nobody can send something in your name. To confirm that the address is really yours, the hub reads one small file from your site: `/.well-known/xrpl-tools-installation`. It holds only the number of your installation. It disappears when you switch the check-in off.

The hub can't start anything on your server.
