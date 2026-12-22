// extension.js
// The main file of Backstory.
// VS Code runs this file when Backstory starts (package.json points here with "main").

const vscode = require("vscode");
const { findWhoChangedThisLine, findGitHubRepo } = require("./git.js");
const { findPullRequestForCommit } = require("./github.js");
const { findTicketIds, findJiraTicket } = require("./jira.js");
const { useStorage, explainWhyCodeExists, answerQuestion, getRememberedSummary } = require("./ai.js");
const { findSlackMessages } = require("./slack.js");

// VS Code's secure storage for passwords and tokens. It is filled in when Backstory starts.
let secretStorage;


// VS Code calls this function once, when Backstory starts.
function activate(context) {
  console.log("Backstory has started.");

  secretStorage = context.secrets;

  // Give ai.js VS Code's permanent storage, so AI summaries are kept after VS Code is closed.
  useStorage(context.globalState);

  // 1. Show a popup when the mouse hovers over any line of code.
  const hoverPopup = vscode.languages.registerHoverProvider(
    { scheme: "file" },
    { provideHover: showBackstoryInPopup }
  );

  // 2. Connect the right-click menu item to a function.
  const rightClickCommand = vscode.commands.registerCommand(
    "backstory.whyIsThisHere",
    showBackstoryInMessage
  );

  // 3. Connect the "Set GitHub Token" command to a function.
  const tokenCommand = vscode.commands.registerCommand(
    "backstory.setGitHubToken",
    askForGitHubToken
  );

  // 4. Connect the "Connect Jira" command to a function.
  const jiraCommand = vscode.commands.registerCommand(
    "backstory.connectJira",
    askForJiraDetails
  );

  // 5. Connect the "Connect Slack" command to a function.
  const slackCommand = vscode.commands.registerCommand(
    "backstory.connectSlack",
    askForSlackToken
  );

  // 6. Connect the "Ask a question about this line" menu item to a function.
  const questionCommand = vscode.commands.registerCommand(
    "backstory.askQuestion",
    askQuestionAboutLine
  );

  // Tell VS Code to clean up all of these when Backstory is turned off.
  context.subscriptions.push(hoverPopup, rightClickCommand, tokenCommand, jiraCommand, slackCommand, questionCommand);
}


// Runs every time the mouse hovers over code.
// It returns the popup that VS Code should show (or nothing).
async function showBackstoryInPopup(document, position) {
  const filePath = document.uri.fsPath;
  const lineNumber = position.line + 1; // VS Code counts lines from 0, git counts from 1

  // document.getText() is the file's text as it is in the editor, including unsaved changes.
  const lineInfo = await findWhoChangedThisLine(filePath, lineNumber, document.getText());

  // No history found (for example, the file is not inside a git project).
  if (lineInfo === null) {
    return null;
  }

  const popupText = new vscode.MarkdownString();
  popupText.appendMarkdown("**Backstory**\n\n");

  if (lineInfo.isNotCommittedYet) {
    popupText.appendMarkdown("This line is new. It has not been committed yet.");
    return new vscode.Hover(popupText);
  }

  // The AI summary, but only if it was already made. Making one takes several seconds,
  // which is too slow for a popup, so it is made by the right-click command instead.
  const aiSummary = getRememberedSummary(lineInfo.commitId);

  if (aiSummary !== null) {
    popupText.appendMarkdown("**Why this code exists (AI summary):**\n\n");
    popupText.appendText(aiSummary);
    popupText.appendMarkdown("\n\n---\n\n");
  }

  // Part 1: the commit (from git).
  popupText.appendMarkdown(`"${lineInfo.summary}"\n\n`);
  popupText.appendMarkdown(`Changed by **${lineInfo.author}** on ${lineInfo.date}\n\n`);
  popupText.appendMarkdown(`Commit: \`${lineInfo.shortCommitId}\`\n\n`);

  // If git.js skipped formatting-only commits, say so, so the user knows why this commit is older.
  if (lineInfo.skippedCommits.length > 0) {
    popupText.appendMarkdown("Skipped formatting-only commits: ");
    popupText.appendText(describeSkippedCommits(lineInfo.skippedCommits));
    popupText.appendMarkdown("\n\n");
  }

  // Part 2: the pull request (from GitHub).
  const pullRequest = await findPullRequestForLine(filePath, lineInfo);

  popupText.appendMarkdown("---\n\n"); // a dividing line

  if (pullRequest === null) {
    popupText.appendMarkdown("_No pull request found for this commit._\n\n");
  } else {
    addPullRequestToPopup(popupText, pullRequest);
  }

  // Part 3: the Jira tickets (from Jira).
  const tickets = await findJiraTicketsForLine(lineInfo, pullRequest);

  for (const ticket of tickets) {
    popupText.appendMarkdown("---\n\n");
    addJiraTicketToPopup(popupText, ticket);
  }

  // Part 4: the team's discussion (from Slack).
  const slackMessages = await findSlackMessagesForLine(lineInfo, pullRequest);

  for (const message of slackMessages) {
    popupText.appendMarkdown("---\n\n");
    addSlackMessageToPopup(popupText, message);
  }

  if (aiSummary === null) {
    popupText.appendMarkdown("---\n\n");
    popupText.appendMarkdown("_Tip: right-click this line and choose \"Backstory: Why is this here?\" for an AI summary._");
  }

  return new vscode.Hover(popupText);
}


// Adds the pull request part to the popup.
function addPullRequestToPopup(popupText, pullRequest) {
  popupText.appendMarkdown(`**Pull request #${pullRequest.number}:** `);
  popupText.appendText(pullRequest.title);
  popupText.appendMarkdown(`\n\nOpened by **${pullRequest.author}**\n\n`);

  if (pullRequest.description !== "") {
    popupText.appendText(pullRequest.description);
    popupText.appendMarkdown("\n\n");
  }

  if (pullRequest.reviewComments.length > 0) {
    popupText.appendMarkdown("**Review comments:**\n\n");

    for (const comment of pullRequest.reviewComments) {
      popupText.appendMarkdown(`- **${comment.author}:** `);
      popupText.appendText(comment.text);
      popupText.appendMarkdown("\n");
    }

    popupText.appendMarkdown("\n");
  }

  popupText.appendMarkdown(`[Open pull request on GitHub](${pullRequest.link})\n\n`);
}


// Adds one Jira ticket to the popup.
function addJiraTicketToPopup(popupText, ticket) {
  popupText.appendMarkdown(`**Jira ${ticket.id}:** `);
  popupText.appendText(ticket.title);
  popupText.appendMarkdown("\n\n");
  popupText.appendText(`${ticket.type}, status: ${ticket.status}`);
  popupText.appendMarkdown("\n\n");

  if (ticket.description !== "") {
    popupText.appendText(ticket.description);
    popupText.appendMarkdown("\n\n");
  }

  popupText.appendMarkdown(`[Open ticket in Jira](${ticket.link})\n\n`);
}


// Adds one Slack message to the popup.
function addSlackMessageToPopup(popupText, message) {
  popupText.appendMarkdown("**Slack:** ");
  popupText.appendText(`#${message.channel}, ${message.author}, ${message.date}`);
  popupText.appendMarkdown("\n\n");
  popupText.appendText(message.text);
  popupText.appendMarkdown(`\n\n[Open message in Slack](${message.link})\n\n`);
}


// Turns the list of skipped formatting commits into one short text.
// For example: "Run prettier" (41b0f1f), "Fix lint warnings" (a3109ef)
function describeSkippedCommits(skippedCommits) {
  const descriptions = [];

  for (const commit of skippedCommits) {
    descriptions.push(`"${commit.summary}" (${commit.shortCommitId})`);
  }

  return descriptions.join(", ");
}


// Runs when the user right-clicks a line and chooses "Backstory: Why is this here?".
async function showBackstoryInMessage() {
  const facts = await collectFactsForCursorLine();

  if (facts === null) {
    return;
  }

  // Take the pieces out of "facts", so we can write "lineInfo" instead of "facts.lineInfo".
  const { lineNumber, lineInfo, pullRequest, tickets, slackMessages, evidence } = facts;

  // The AI model chosen in VS Code's settings (package.json sets "llama3.2" as the default).
  const modelName = vscode.workspace.getConfiguration("backstory").get("aiModel");

  // Asking the AI can take several seconds, so show a "thinking" message while we wait.
  const aiSummary = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Backstory is thinking..." },
    () => explainWhyCodeExists(evidence, modelName)
  );

  // Build the text of the dialog box step by step, and add a button for each thing that can be opened.
  let details = "";

  if (aiSummary !== null) {
    details = details + aiSummary + "\n\n";
  } else {
    details = details + `(No AI summary. Make sure Ollama is installed and running, and download the model with: ollama pull ${modelName})\n\n`;
  }

  details = details + `Line ${lineNumber} was changed by ${lineInfo.author} on ${lineInfo.date}.\n`;
  details = details + `Commit message: "${lineInfo.summary}"`;

  if (lineInfo.skippedCommits.length > 0) {
    details = details + `\nSkipped formatting-only commits: ${describeSkippedCommits(lineInfo.skippedCommits)}`;
  }

  const buttons = [];

  if (pullRequest !== null) {
    details = details + `\nPull request #${pullRequest.number}: ${pullRequest.title}`;
    buttons.push("Open pull request");
  }

  if (tickets.length > 0) {
    details = details + `\nJira ${tickets[0].id}: ${tickets[0].title}`;
    buttons.push("Open Jira ticket");
  }

  if (slackMessages.length > 0) {
    details = details + `\nSlack, #${slackMessages[0].channel}, ${slackMessages[0].author}: "${slackMessages[0].text}"`;
    buttons.push("Open Slack message");
  }

  buttons.push("Ask a question");

  // Show a dialog box in the middle of the screen ("modal"), so there is room for the whole explanation.
  // "clickedButton" is the text of the button the user clicks (or undefined if they close the box).
  const clickedButton = await vscode.window.showInformationMessage(
    "Backstory: Why is this here?",
    { modal: true, detail: details },
    ...buttons
  );

  if (clickedButton === "Open pull request") {
    vscode.env.openExternal(vscode.Uri.parse(pullRequest.link));
  }

  if (clickedButton === "Open Jira ticket") {
    vscode.env.openExternal(vscode.Uri.parse(tickets[0].link));
  }

  if (clickedButton === "Open Slack message") {
    vscode.env.openExternal(vscode.Uri.parse(slackMessages[0].link));
  }

  if (clickedButton === "Ask a question") {
    await askQuestionsInALoop(evidence);
  }
}


// Runs when the user right-clicks a line and chooses "Backstory: Ask a question about this line".
async function askQuestionAboutLine() {
  const facts = await collectFactsForCursorLine();

  if (facts === null) {
    return;
  }

  await askQuestionsInALoop(facts.evidence);
}


// Collects everything Backstory knows about the line where the cursor is.
// Both right-click commands use it. Shows a message and gives back null if there is nothing to explain.
async function collectFactsForCursorLine() {
  const editor = vscode.window.activeTextEditor;

  // The command can also be run from the Command Palette with no file open.
  if (!editor) {
    vscode.window.showWarningMessage("Backstory: Please open a file first.");
    return null;
  }

  const filePath = editor.document.uri.fsPath;
  const lineNumber = editor.selection.active.line + 1; // the line where the cursor is

  const lineInfo = await findWhoChangedThisLine(filePath, lineNumber, editor.document.getText());

  if (lineInfo === null) {
    vscode.window.showInformationMessage(
      "Backstory: No history found. Is this file inside a git project?"
    );
    return null;
  }

  if (lineInfo.isNotCommittedYet) {
    vscode.window.showInformationMessage(
      `Backstory: Line ${lineNumber} is new. It has not been committed yet.`
    );
    return null;
  }

  const pullRequest = await findPullRequestForLine(filePath, lineInfo);
  const tickets = await findJiraTicketsForLine(lineInfo, pullRequest);
  const slackMessages = await findSlackMessagesForLine(lineInfo, pullRequest);

  // Everything we found, for the AI to read.
  const evidence = {
    commitId: lineInfo.commitId,
    lineOfCode: editor.document.lineAt(lineNumber - 1).text.trim(),
    commitMessage: lineInfo.summary,
    commitAuthor: lineInfo.author,
    commitDate: lineInfo.date,
    pullRequest: pullRequest,
    tickets: tickets,
    slackMessages: slackMessages,
  };

  return { lineNumber, lineInfo, pullRequest, tickets, slackMessages, evidence };
}


// Asks the user for a question, shows the AI's answer, and repeats while they click "Ask another question".
async function askQuestionsInALoop(evidence) {
  const modelName = vscode.workspace.getConfiguration("backstory").get("aiModel");
  let keepAsking = true;

  while (keepAsking) {
    const question = await vscode.window.showInputBox({
      title: "Backstory: Ask a question about this line",
      prompt: "For example: Can I remove this? Who should I ask about it? Why this number?",
      ignoreFocusOut: true,
    });

    // Escape or an empty question: stop asking.
    if (question === undefined || question.trim() === "") {
      return;
    }

    const answer = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Backstory is thinking..." },
      () => answerQuestion(evidence, question.trim(), modelName)
    );

    let details;

    if (answer !== null) {
      details = `Question: ${question.trim()}\n\n${answer}`;
    } else {
      details = `(No answer. Make sure Ollama is installed and running, and download the model with: ollama pull ${modelName})`;
    }

    const clickedButton = await vscode.window.showInformationMessage(
      "Backstory: Your question",
      { modal: true, detail: details },
      "Ask another question"
    );

    // Ask again only if the user clicked "Ask another question". Closing the box ends the loop.
    keepAsking = clickedButton === "Ask another question";
  }
}


// Finds the pull request for a line, using git.js and github.js together.
// Gives back null if the project is not on GitHub, or the commit has no pull request.
async function findPullRequestForLine(filePath, lineInfo) {
  const repo = await findGitHubRepo(filePath);

  if (repo === null) {
    return null;
  }

  const token = await secretStorage.get("githubToken");

  return await findPullRequestForCommit(repo, lineInfo.commitId, token);
}


// Finds the Jira tickets for a line (at most 3).
// It looks for ticket IDs in the commit message, the PR title and the PR branch name.
// Gives back an empty list if Jira is not connected or no tickets are found.
async function findJiraTicketsForLine(lineInfo, pullRequest) {
  const connection = await getJiraConnection();

  if (connection === null) {
    return [];
  }

  const ticketIds = findTicketIdsForLine(lineInfo, pullRequest);
  const tickets = [];

  for (const ticketId of ticketIds) {
    const ticket = await findJiraTicket(connection, ticketId);

    if (ticket !== null) {
      tickets.push(ticket);
    }
  }

  return tickets;
}


// Finds the ticket IDs for a line (at most 3), in the commit message, the PR title and the PR branch name.
// Used for Jira and for Slack.
function findTicketIdsForLine(lineInfo, pullRequest) {
  const textsToSearch = [lineInfo.summary];

  if (pullRequest !== null) {
    textsToSearch.push(pullRequest.title, pullRequest.branchName);
  }

  return findTicketIds(textsToSearch).slice(0, 3);
}


// Finds Slack messages that mention the line's ticket IDs or its pull request (at most 3).
// Gives back an empty list if Slack is not connected or nothing is found.
async function findSlackMessagesForLine(lineInfo, pullRequest) {
  const token = await secretStorage.get("slackToken");

  if (!token) {
    return [];
  }

  // Ticket IDs are searched even when Jira is not connected.
  const searchWords = findTicketIdsForLine(lineInfo, pullRequest);

  // The PR link without "https://", because people paste links in different ways.
  if (pullRequest !== null) {
    searchWords.push(pullRequest.link.replace("https://", ""));
  }

  return await findSlackMessages(token, searchWords);
}


// Reads the saved Jira details from secure storage.
// Gives back null if Jira has not been connected yet.
async function getJiraConnection() {
  const siteAddress = await secretStorage.get("jiraSiteAddress");
  const email = await secretStorage.get("jiraEmail");
  const apiToken = await secretStorage.get("jiraApiToken");

  if (!siteAddress || !email || !apiToken) {
    return null;
  }

  return { siteAddress: siteAddress, email: email, apiToken: apiToken };
}


// Runs when the user chooses "Backstory: Set GitHub Token" from the Command Palette.
async function askForGitHubToken() {
  const token = await vscode.window.showInputBox({
    title: "Backstory: GitHub Token",
    prompt: "Paste your GitHub personal access token. Leave it empty and press Enter to remove the saved token.",
    password: true,        // show dots instead of the real characters
    ignoreFocusOut: true,  // don't close the box if the user clicks somewhere else
  });

  // The user pressed Escape, so do nothing.
  if (token === undefined) {
    return;
  }

  if (token === "") {
    await secretStorage.delete("githubToken");
    vscode.window.showInformationMessage("Backstory: GitHub token removed.");
  } else {
    await secretStorage.store("githubToken", token.trim());
    vscode.window.showInformationMessage("Backstory: GitHub token saved securely.");
  }
}


// Runs when the user chooses "Backstory: Connect Slack" from the Command Palette.
async function askForSlackToken() {
  const token = await vscode.window.showInputBox({
    title: "Backstory: Connect Slack",
    prompt: "Paste your Slack user token (it starts with xoxp-). Leave it empty and press Enter to disconnect Slack.",
    password: true,
    ignoreFocusOut: true,
  });

  // The user pressed Escape, so do nothing.
  if (token === undefined) {
    return;
  }

  if (token === "") {
    await secretStorage.delete("slackToken");
    vscode.window.showInformationMessage("Backstory: Slack disconnected.");
    return;
  }

  // Only user tokens can search Slack. Bot tokens start with "xoxb-" and would not work.
  if (!token.trim().startsWith("xoxp-")) {
    vscode.window.showWarningMessage("Backstory: That is not a Slack user token. It should start with xoxp-. Nothing was saved.");
    return;
  }

  await secretStorage.store("slackToken", token.trim());
  vscode.window.showInformationMessage("Backstory: Slack connected.");
}


// Runs when the user chooses "Backstory: Connect Jira" from the Command Palette.
// It asks 3 questions, one after another, and saves the answers in secure storage.
async function askForJiraDetails() {
  // Question 1 of 3: the Jira site address.
  const siteAddress = await vscode.window.showInputBox({
    title: "Backstory: Connect Jira (1 of 3)",
    prompt: "Your Jira site address, for example https://mycompany.atlassian.net. Leave it empty and press Enter to disconnect Jira.",
    ignoreFocusOut: true,
  });

  // The user pressed Escape, so do nothing.
  if (siteAddress === undefined) {
    return;
  }

  // An empty address means "disconnect Jira".
  if (siteAddress.trim() === "") {
    await secretStorage.delete("jiraSiteAddress");
    await secretStorage.delete("jiraEmail");
    await secretStorage.delete("jiraApiToken");
    vscode.window.showInformationMessage("Backstory: Jira disconnected.");
    return;
  }

  // Question 2 of 3: the email address.
  const email = await vscode.window.showInputBox({
    title: "Backstory: Connect Jira (2 of 3)",
    prompt: "The email address you use to log in to Jira.",
    ignoreFocusOut: true,
  });

  // Escape or an empty answer: stop without saving anything.
  if (!email) {
    return;
  }

  // Question 3 of 3: the API token.
  const apiToken = await vscode.window.showInputBox({
    title: "Backstory: Connect Jira (3 of 3)",
    prompt: "Your Jira API token. You can create one at id.atlassian.com, under Security, then API tokens.",
    password: true,
    ignoreFocusOut: true,
  });

  if (!apiToken) {
    return;
  }

  await secretStorage.store("jiraSiteAddress", tidySiteAddress(siteAddress));
  await secretStorage.store("jiraEmail", email.trim());
  await secretStorage.store("jiraApiToken", apiToken.trim());

  vscode.window.showInformationMessage("Backstory: Jira connected. Your details are saved securely.");
}


// Makes a site address tidy, so it can be used in web addresses.
// For example: "mycompany.atlassian.net/" becomes "https://mycompany.atlassian.net".
function tidySiteAddress(siteAddress) {
  let address = siteAddress.trim();

  if (!address.startsWith("http")) {
    address = "https://" + address;
  }

  while (address.endsWith("/")) {
    address = address.substring(0, address.length - 1); // remove the last character
  }

  return address;
}


// VS Code calls this when Backstory is turned off.
// We have nothing extra to clean up, so it stays empty.
function deactivate() {}


// Share these two functions with VS Code.
module.exports = { activate, deactivate };
