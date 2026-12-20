---
title: Send and receive
description: Send XRP, check a payment before you sign, and show your receive QR code.
group: Using the app
---

Everything about your funds is under **My Account**: balance, swapping, sending, receiving and your payment history. The tabs are **Swap** (opens first), **Send**, **Receive** and **History**. The balance and the history update by themselves when a payment is confirmed; you don't need to reload the page.

## Balance, reserve and available

| Shown | Meaning |
| --- | --- |
| **Balance** | All XRP on your account. |
| **Reserve** | XRP the XRP Ledger keeps locked: a base reserve per account plus a small amount per object you own (trust lines, offers, NFT pages). You can't send it. |
| **Available** | What you can send: balance minus reserve, minus a tiny buffer for the fee. |

The page shows the live reserve values of the network.

## Send XRP

1. Enter the **destination** address (starts with `r`).
2. Enter the **amount** in XRP, or click **Max** to send everything available.
3. Add a **destination tag** if the receiver asked for one. Exchanges and custodial services need it to credit your account. *Sending to an exchange without its tag can lose the payment.*
4. Click **Review payment**. The site checks the payment on the ledger first (see below) and shows a summary.
5. Click **Confirm and sign** and sign in your wallet:
   - **Xaman:** a QR code appears. Scan it, or tap **Open in Xaman** on your phone. The request expires after 60 seconds.
   - **WalletConnect:** the request appears in your connected wallet. Approve it there.
   - **Passkey wallet:** confirm with your passkey (and PIN, if your vault uses one). Signing happens in the browser where you created the wallet: see [Passkey wallet and seed backup](/help/passkey-wallet).
6. The page follows the payment until the ledger has **validated** it and shows the result, with a link to the transaction in the XRPL explorer.

You can click **Cancel request** while the request waits in your wallet. Once you have signed, the payment can't be stopped.

Every payment carries a short public memo, *Sent with XRPL TOOLS by xrpl.army*. The review shows it before you sign.

## Address book

The **Address book** sits next to the payment form on the **Send** tab. Only you see it; it belongs to your login.

- **Add** saves a recipient: **Name**, **Address**, **Destination tag** (optional), **Group** (optional, for example *Exchanges* or *Friends*) and **Note** (optional).
- Recipients are sorted by name under their first letter. **Search** finds a name, address, tag, group or note.
- Click a name to fill in the address and the tag of the payment. Then enter the amount and review as usual.
- When the address in the form is saved, its name shows under the field and in the review. A new address can be saved with **Save this recipient in the address book** under the form.
- **Edit** changes or deletes an entry. The same address can be saved more than once with different tags, for example two accounts at one exchange.

The address book only fills in the form. Every payment is still checked on the ledger and signed in your own wallet.

## Checks before you sign

Before you sign, the site checks the payment on the ledger and tells you if:

- your wallet is not activated yet, or the amount is more than you can send,
- the destination account doesn't exist. The first payment to a new account must be at least the base reserve, and that amount stays locked in the new account,
- the destination **requires a destination tag** and you didn't enter one,
- the destination accepts payments only from accounts it has authorised,
- the destination has asked not to receive XRP (a warning: you may still send).

Errors block the payment. Warnings appear in yellow and you decide.

## Payment results

| What you see | Meaning |
| --- | --- |
| *Scan the QR code with Xaman* or *Confirm the payment in your wallet app* | The request is waiting in your wallet. |
| *Signed. Waiting for the ledger to validate it* | Sent to the network. This usually takes a few seconds. |
| *Sent. Validated in ledger …* | Done. The XRP has arrived. **View transaction** opens it in the explorer. |
| *The payment failed on the ledger* | The network refused it, and the message says why. Only the network fee was spent. |
| *You declined the request* or *The request expired* | Nothing was sent. |

## Receive XRP

The **Receive** card shows your address and a QR code. Payers scan it with their wallet, or you click **Copy** and send them the address.

Want to tell incoming payments apart? Enter a **destination tag**: the QR code then contains it too, and Xaman fills it in when scanning.

## History

**Payments and swaps** lists payments in and out of your account and your swaps, newest first, with the memo if there is one. A swap shows what left your account and what came in; if it was not filled because the price moved, it says **not filled** and nothing moved except the network fee. With a platform fee, the fee is listed as its own payment. Orders are in the **Open** and **Filled** tabs next to the order book. The result in the last column links to the transaction in the explorer. **Load more** shows older ones.

## Limits

The admin can limit the amount per payment and the number of payments per hour, or pause sending for a while. If sending is paused, Balance, Receive and History still work.
