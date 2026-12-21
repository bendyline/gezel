---
id: cameras-and-lookouts
title: "Cameras and lookouts: keep an eye on a room"
order: 7.7
summary: Connect a webcam to a project, let gezel notice what happens in view, and tell it what to do when it sees something.
---

# Cameras and lookouts

A project can watch a room through a webcam or a computer's built-in camera. Gezel notices when something moves, can ask an on-device vision model what it sees, and keeps the moments worth keeping. A **lookout** tells it what to watch for and what to do: *when the mud room camera sees the cat squatting on the floor, play the alarm and tell me.*

The pictures never leave your computer unless you say so.

## Add a camera

1. Open the project's **Tools** tab, choose **Add connection** under **Connections**, then **Webcam**.
2. Pick the camera and press **Take a test picture** to check the view.
3. Choose **what to keep**:
   - **Moments**: only what the camera found worth noting (the default),
   - **While moving**: a picture every few seconds while something moves,
   - **On a schedule**: a picture every few seconds, from once a second to once a minute,
   - **Nothing**: just the live view.
4. Leave **Recognize what's happening** on if you want the vision model to look at what moves. Lookouts that ask a question need it.

Gezel reads cameras through **ffmpeg**. If it's missing, the setup shows how to install it.

While any camera is watching, the titlebar says so, and the camera's light is on. Click the indicator to pause a camera from anywhere. The emergency stop pauses every camera until you resume each one.

## What it keeps

Every time something happens in view (a person walks through, the cat comes in and sits down), gezel treats it as one **moment**. A moment is saved as a short note in the project with up to three pictures and what the vision model saw, so you and Gezel can find it later: "when was the cat last in the mud room?"

Saved pictures from **While moving** and **On a schedule** stay in a private folder on this computer, never in a synced folder. They're kept for as many days as you choose, up to a size limit, and the oldest go first. Moments are kept for 90 days.

## Lookouts

Under **Lookouts**, press **Add a lookout** and finish the sentence:

- **When** the camera **sees** anything moving, a person, a pet, or something specific. For something specific, write a yes-or-no question like *Is a cat squatting or pooping on the floor?* Tick **Only when it is clearly happening** to wait for a second picture before acting.
- **Then** tell you, play a sound, say something out loud, send it to your phone, email you, ask someone on the crew to follow up, or run a plan.

Each lookout acts at most once per moment, rests after it acts (10 minutes by default), and stops for the day at its limit. You can limit it to certain hours, snooze it for an hour, or press **Test** to hear and see exactly what it does.

The **Recently** list shows every time a lookout acted, the picture it acted on, and what happened to each action. If something was held, it says why, in plain words. Press **Not this** on a false alarm.

### What needs what

- **Sounds, spoken alerts and notifications** work at every security level.
- **Phone alerts** use the phone channel from Settings.
- **Email** needs a mail account connected to the project and the **Free** security level. A lookout only ever emails the addresses you typed on it.
- **Asking someone on the crew** and **running a plan** need Gezel to be set to run tasks. If whoever follows up runs on a cloud model, they can't see the pictures unless you turn on **Let cloud AI see these pictures** for that camera; otherwise the action is held and the list says so.

Gezel can **propose** a lookout, but it stays off until you approve it. It can never turn on, change, or widen a lookout on its own.

### A lookout on pull requests

A project that mirrors a GitHub repository's pull requests (add **GitHub Pull Requests** under Connections) can keep a lookout on them too:

- **When** the pull requests **have** a new pull request, new commits on one, or either. A draft waits until it is ready for review, unless you tick **Drafts too**.
- **Then** the same choices as for a camera. **Run a plan** with *Pull Request Review* reviews each one. The plan is told which pull request, and the review stays on this computer.

Gezel checks every few minutes. A lookout starts from the pull requests that are open when you add it, so it never works through the old ones. It runs one plan at a time. Commits pushed while a review is running are reviewed afterwards, once, at the newest commit. Anything the day's limits hold back is picked up the next day.

All lookouts together may start AI work 10 times a day. On a computer set aside to review pull requests, raise that under **Settings → General → Lookouts**, and raise the lookout's own limit under **Name and limits**.

A pull request's title, description, comments and code are written by other people. Gezel treats them as material to review: nothing written in one can change what a lookout does.

The review reads the pull request's own code, checked out on this computer just for that run, not whatever branch your copy of the project is on. Nothing in that run can change your files.

To have finished reviews posted to the pull request, add **GitHub Pull Request Reviews** under Connections. Each review waits for your approval until you turn on **Post reviews without asking first**. Even then, a pull request from a fork by someone without write access waits for you, unless you also turn on **Also post on pull requests from outside contributors without asking**. A review is a summary comment, replaced when the pull request is reviewed again, plus each finding as a comment on the line it's about. When a fix is a small change to those lines, the comment carries it as a suggestion the author can apply with one click. A finding already posted isn't posted again. Gezel never approves or blocks a merge, and never pushes changes to anyone's branch.

Reviews are posted as the GitHub account this computer is signed in to. On a computer set aside for reviews, sign in to the GitHub CLI as an account made for it, so reviews are not posted in your name.

## Privacy

- Pictures, motion detection and the vision model all run on this computer.
- A camera's pictures are shown only to models that run on this computer. A cloud model gets a description made here, unless you allow cloud AI for that camera.
- What the vision model writes is treated as untrusted: a sign held up to the camera can't send an email or start work, because lookouts act only on yes-or-no answers and your own instructions.
- Removing a camera deletes the pictures it saved. The moments it recorded stay in the project until you delete them.
