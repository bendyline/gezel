---
id: openrouter
title: Use Gezel with OpenRouter
order: 3.5
summary: One sign-in for hundreds of AI models, some of them free. How to set it up, choose a model, keep spending in check, and decide who may see what you send.
ogHeadline: Hundreds of AI models, one sign-in
subcategory:
  id: how-gezel-works
  title: How Gezel works
  order: 1
---

# Use Gezel with OpenRouter

[OpenRouter](https://openrouter.ai) gives you hundreds of AI models from many companies through one account, some of them free. Gezel can run your crew on any of them that can use tools. It is a good choice when your computer can't run a strong model of its own, or when you want to try Claude, GPT, Gemini and open models without an account at each company.

You use your own OpenRouter account and pay OpenRouter directly. Gezel adds no charge, and there is no Gezel server in between.

## Sign in

1. Open **Settings → Artificial intelligence → OpenRouter**.
2. Choose **Sign in with OpenRouter**. Your browser opens OpenRouter's page.
3. Sign in or create an account, check the spending limit it suggests for Gezel ($10, which you can change), and allow Gezel.
4. OpenRouter connects back to Gezel on your computer, at the `localhost` address Gezel showed you when you started. Go back to Gezel. It has its own key now, stored in your computer's keychain, or in an encrypted file in Gezel's folder where there is no keychain.

Gezel waits 30 minutes for you to finish. If you closed OpenRouter's page, choose **Open the page again**. If you choose **Cancel sign-in** and start over, close the earlier OpenRouter page, because the address it returns to has changed.

If you use Gezel in a web browser, on a server or in Docker, OpenRouter shows you a code instead of returning to the app. Paste it into Gezel and choose **Finish signing in**. The code works once, for ten minutes.

You can also make a key on [OpenRouter's keys page](https://openrouter.ai/keys) and paste it under **Or paste a key**. On the command line, put the key in an environment variable and run `gezel secret set openrouterApiKey --env <VARIABLE>`.

## Start free, or use credits

After you sign in, Gezel asks how you want to start. You can change the answer at any time.

- **Start free** uses only models that cost nothing. OpenRouter allows 20 requests a minute and 50 a day, or 1,000 a day once you have bought about $10 of credit. One task can take dozens of requests, so 50 is enough to try Gezel but not for a day's work. Companies that train on what you send are skipped here too, which leaves out some free models. You can allow them in **Settings → OpenRouter**, under **Privacy**.
- **Use credits** uses a paid model that Gezel is tested with, and pays for it from your OpenRouter credit.

If Gezel had no working model before, your crew uses OpenRouter from then on. If it had one, your crew stays on it until you choose **Use OpenRouter for my crew**.

## Choose a model

The model list opens on a short **Recommended** group, then shows every model that can use tools, by company. Type to search by name, company or a word such as "free". Each row shows the price for a million tokens going in and coming out, how much the model can read at once, and whether it can look at pictures.

You can give each crew member a model of their own. A common setup is a cheaper model for everyday chat, and a stronger one for the crew member who checks the work.

Gezel sends at most about 256,000 tokens at a time, even to a model that takes a million, because each step of a task pays for the whole conversation again. It summarizes older messages before that point and keeps the full conversation on your computer.

## Keep spending in check

- **The limit is on the key, and OpenRouter enforces it.** When it is used up, a task pauses and tells you why. Raise the limit on OpenRouter's page, or pick another model, and continue the task.
- **Each reply shows what it cost,** including every tool step it took. OpenRouter also charges for a reply you stop partway, and its cost usually appears within about 15 seconds. **Settings → OpenRouter** shows today's and this month's spending, and what is left of the limit.
- **Night work waits for a limit.** If your key has no spending limit, Gezel doesn't run tasks, or write summaries and reviews of your folders, on a paid model overnight unless you allow that in **Settings → OpenRouter**. Short upkeep, such as saving memories from finished conversations, still runs. The [Night Shift](../conceptual/night-shift.md) also stops while part of the limit is left, so there is some for the next day.
- **On free models, Gezel makes fewer requests of its own.** Work such as saving memories waits until there are several messages to go through at once.

OpenRouter's [activity page](https://openrouter.ai/activity) lists every request with its price.

## Pictures, speech and transcription

These are separate choices, and none of them changes when you sign in:

- **Pictures:** choose OpenRouter in **Settings → Image generation**. When a gezel wants to make or change a picture, Gezel asks you first, with the price when OpenRouter gives one.
- **Reading aloud and transcription:** choose OpenRouter for either one in **Settings → Audio**. Transcribing files in the background, and everything your cameras and lookouts do, always stays on your computer.

## Who sees what you send

What you send goes to OpenRouter and to the company that runs the model you picked. That includes the files Gezel reads for the conversation.

- **Companies that train on what they receive are skipped.** This applies to every request, unless you turn on **Allow free models that may train on what you send**. Even then, only free models may use those companies.
- **You can go further.** **Use only companies that keep nothing** limits requests to companies that store none of what you send. Fewer models are available with it on.
- **Some data never goes to OpenRouter.** What you connected and kept on this computer, such as Gmail or Google Drive, and pictures from your cameras stay on models that run here. [What leaves this computer](what-leaves-this-computer.md) has the full list.
- **At the strictest security level, OpenRouter is off.**

Requests also tell OpenRouter that they come from Gezel. OpenRouter counts them on its public pages for apps. The label names the app only, never you, your project or your computer.

OpenRouter has its own [privacy settings](https://openrouter.ai/settings/privacy) for your account, and Gezel's model list follows them.

## If something goes wrong

| What Gezel says | What to do |
| --- | --- |
| OpenRouter refused the saved key | The key was deleted or has expired. Sign in again. |
| Your OpenRouter account is out of credit | Add credit on OpenRouter's page, or pick a free model. |
| Your OpenRouter key has reached its spending limit | Raise the limit on OpenRouter's keys page, or wait until it starts over. |
| You have used today's free requests | Wait until the time in the message, or choose **Use credits**. |
| No company running this model fits your privacy choices | Pick another model, or change your choices under **Privacy** in **Settings → OpenRouter**. |
| OpenRouter has no model with this name | The model was renamed or removed. Pick another model. |
| No company running this model accepts every setting | If you changed the model's settings, reset them. Otherwise, pick another model. |
| The model is busy | Gezel has already tried again a few times. Wait a minute, or pick another model. |

## Sign out

**Sign out** removes the key from your computer. The key itself keeps working until you delete it on [OpenRouter's keys page](https://openrouter.ai/keys), so delete it there too if you no longer need it.
