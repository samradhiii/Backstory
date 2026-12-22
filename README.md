# Backstory

**Every line of code has a backstory.** Backstory is a VS Code extension that tells you *why* a line of code exists: who changed it, which pull request and Jira ticket it came from, what the team said about it in Slack, and a short AI summary of the reason.

![Backstory explaining a line of code with the local AI](images/ai-dialog.png)

## Why I built it

Code tells you *what* it does, but almost never *why*. The reason for a strange check, a magic number or a "don't touch this" line is scattered across commit messages, pull request discussions, Jira tickets and Slack threads, and nobody has time to dig through all of them.

So people either leave the code alone forever, or delete it and break something. Backstory collects that history for you, right where you are reading the code.

## Features

- **Hover popup:** hover over any line to see the commit that wrote it, the pull request, linked Jira tickets and Slack messages.
- **"Why is this here?":** right-click a line to get a 2–3 sentence AI explanation, based only on the real history.
- **Follow-up questions:** ask things like *"Can I remove this?"* or *"Who should I ask about it?"*.
- **Skips formatting commits:** if the last change was "Run prettier" or "Fix lint warnings", Backstory looks further back for the commit that really wrote the line (`git blame -w` and `--ignore-rev`).
- **Works with unsaved changes:** the editor's current text is sent to `git blame --contents -`, so line numbers always match what you see.
- **Honest AI:** the model is told to use only the evidence and to say "not recorded" instead of guessing.
- **Private and free:** the AI runs on your own computer with [Ollama](https://ollama.com). Tokens are kept in VS Code's secure storage.

## How it works

```
You hover / right-click a line
        |
        v
git.js     -> git blame: who changed the line, when, commit message (skips formatting commits)
github.js  -> the pull request for that commit, its description and review comments
jira.js    -> ticket IDs (like PAY-231) found in the commit/PR, and what each ticket says
slack.js   -> Slack messages that mention the ticket or the pull request
ai.js      -> a local AI (Ollama) reads all of that and explains why the line exists
        |
        v
Popup or dialog in VS Code
```

Every source is optional. If GitHub, Jira or Slack isn't connected, that part is simply skipped.

### Example: the hover popup

```
Backstory
Why this code exists (AI summary):
This check sends payments above 49,999 to manual review, because an RBI rule (Jira PAY-231) requires it.
-------------------------------------------------------------
"PAY-231: Add manual review for high payments"
Changed by Amit Sharma on 12 Mar 2025
Commit: 4d48485
Skipped formatting-only commits: "Fix lint warnings" (a3109ef), "Run prettier" (41b0f1f)
-------------------------------------------------------------
Pull request #482: RBI compliance check
-------------------------------------------------------------
Jira PAY-231: RBI compliance for high payments
Story, status: Done
-------------------------------------------------------------
Slack: #payments-team, amit, 12 Mar 2025
RBI says payments above 50k need manual review. Can we do this before Friday?
```

## Getting started

1. Install [Ollama](https://ollama.com) and download the model:
   ```
   ollama pull llama3.2
   ```
2. Clone this repository and open the folder in VS Code.
3. Press **F5**. A new VS Code window opens with Backstory running.
4. In that window, open any project that uses git, hover over a line, or right-click it and choose **Backstory: Why is this here?**

### Optional connections (Command Palette: Ctrl+Shift+P)

| Command | What you need |
|---|---|
| Backstory: Set GitHub Token | A GitHub personal access token (needed for private repositories) |
| Backstory: Connect Jira | Your Jira site address, email and API token |
| Backstory: Connect Slack | A Slack **user** token (starts with `xoxp-`) with the `search:read` scope |

### Settings

| Setting | Default | Meaning |
|---|---|---|
| `backstory.aiModel` | `llama3.2` | The Ollama model used for summaries and answers |

## Project structure

| File | Job |
|---|---|
| `package.json` | The extension's manifest: commands, menus, settings |
| `extension.js` | The main file: hover popup, commands, dialogs |
| `git.js` | Runs `git blame` and finds the GitHub repository |
| `github.js` | Finds the pull request for a commit |
| `jira.js` | Finds ticket IDs and asks Jira about them |
| `slack.js` | Searches Slack for related messages |
| `ai.js` | Talks to the local AI, and saves summaries |

## A bug worth mentioning

The first real test inside VS Code got stuck on "Backstory is thinking..." forever, even though the same code worked in plain Node.js. Ollama's log showed the request never arrived: inside VS Code, `fetch` is replaced by VS Code's own version, and its requests to a program on the same computer got stuck. The fix was to call Ollama with Node's `http` module, use `127.0.0.1` instead of `localhost`, and add a 3-minute time limit so it can never hang again.

## Limitations

- A summary takes about 10–30 seconds on a laptop without a graphics card.
- Formatting commits are recognised by words in their message, so one with an unusual message isn't skipped.
- Slack mentions are shown as "@someone".

## Built with

JavaScript, the VS Code Extension API, Node.js (`child_process`, `http`), git, the GitHub, Jira and Slack REST APIs, and Ollama (llama3.2).
