---
title: Website Builder
description: Build pages from ready-made blocks, your menu and start page; choose the design and logo of your site.
group: For admins
admin: true
---

The **Website Builder** turns the stack into your own website: your pages, your menu and your start page. It is free and needs the [Coding Agent](/help/coding-agent) module.

Design and logo need no module and no agent: **Admin → Design** is there on every install.

## Set it up

1. Activate the **Coding Agent** under **Admin → Modules**.
2. Activate the **Website Builder** there too. The section **Website** appears in the admin menu.

You don't need an API key for pages from blocks and the menu. Only the agent needs one.

## Pages

**Admin → Pages** builds pages without code and without the agent.

1. Choose **New page** and enter a title. Your first page becomes the start page.
2. Under **Add a block**, choose what you need. Fill in the form; the preview shows every change.
3. The arrows change the order, **Copy** doubles a block, **✕** removes it and **Undo** takes back the last steps.
4. **Check and publish** leads to the Builder. It lists what is still missing, for example example texts, and puts the page online.

| Block | What it shows |
| --- | --- |
| Welcome | Large title with text, image and up to two buttons |
| Text | Heading and text, with an image on the left or right |
| Slider | Up to 12 slides with an image or a YouTube video; text and button lie on the image |
| Gallery | Up to 60 images; a click shows them full screen |
| FAQ | Questions that open to show the answer |
| Prices | Up to 4 offers side by side |
| Team | People with photo, role and link |
| Countdown | Time left until a date, in the visitor's time zone |
| XRP price | Live price of XRP in RLUSD and the RLUSD on the XRP Ledger |

Changes are saved in the draft right away. Visitors see them only after you publish.

**Images:** upload them in the form, or use images that are already in the draft. Add a short description for people who can't see them. Use only images you may use.

**Slider images:** if an important part is cut off, choose the visible part: top, middle or bottom.

**YouTube videos:** paste the address of the video into a slide. The slide shows the preview image of the video; choose an image of your own to replace it. The video opens large when a visitor clicks on it. Nothing is loaded from YouTube before that, and the slide says so: the preview image is stored on your server as `youtube-….jpg`. The Privacy Policy mentions YouTube as long as a published page has a video.

**Prices** are text only. The block doesn't take payments.

### Edit what the agent has written

Pages from the agent appear here too, without using the agent and without cost. Each section has its own card with a dashed border:

- Open a card to change its texts, images, buttons and links.
- Cards, questions and list entries inside a section can be moved, copied and removed one by one.
- The arrows move a whole section, and **✕** removes it. You can put blocks between the sections.
- In the text fields, `**bold**`, `*italic*` and `[text](address)` work.

Icons, colors and the arrangement inside a section stay as they are; ask the agent to change those. The agent leaves your blocks alone unless you ask it to change them. A block that the agent has rewritten becomes a section like the others.

A link in the preview opens that page in the editor.

## Design

**Admin → Design** (with the Website Builder: **Design and menu**). Choose one of the templates. You can change the colors for the background, cards, text and buttons, and the font and corners. The preview shows the result before you save. Colors that would make text hard to read are refused.

The design applies to the whole site, including the login, My Account and the admin panel. Pages written by the agent use the same colors, so they change with the template.

## Logo

Upload a PNG, SVG, WebP or JPG of up to 512 KB. It replaces the logo in the header and the browser tab. The name next to it is under **Admin → Settings → General**. Wallet apps use the **Icon URL** from the same place.

## Menu

Add up to 6 entries: Home, Help, Support, your published pages, or any address that starts with `https://`. The arrows change the order.

These entries always follow yours: **My Account** for people who are logged in, **Get this App** and **Admin** for admins. If the menu doesn't fit on the screen, it moves behind the menu button.

When you publish new pages in the Builder, it offers to add them to the menu right away; you can change the names there. Later you find all published pages in the list here. If you take a page offline, its entry is hidden until the page is back.

## Your start page

Your first page under **Pages** is the start page. You can also ask the agent for one, or name your file `index.html`. Once it is published, visitors see it as **Home**.

## Switch it off

**Admin → Modules → Website Builder → Deactivate** brings back the standard menu and start page. Pages and menu are kept for later. Design and logo stay as they are; change them under **Admin → Design**.

To delete the pages, tick **Delete all page data** before you click **Deactivate**. This removes the draft with all pages and images, every published version, earlier tasks of the agent and the menu. Design and logo are kept. It can't be undone. Server backups made earlier still contain them; see [Updates and backups](/help/updates-and-backups).

 The Coding Agent can't be switched off while the Website Builder is active.
