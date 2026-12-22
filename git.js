// git.js
// Everything Backstory needs from git lives in this file.
// extension.js asks a question, this file runs git and gives back a simple answer.

const { execFile } = require("child_process");
const { promisify } = require("util");
const path = require("path");

// execFile runs another program (here: git) from our code.
// promisify lets us use it with "await", so we can wait for git's answer.
const runProgram = promisify(execFile);

// When a line has never been committed, git uses this fake commit ID (40 zeros).
const NOT_COMMITTED_YET_ID = "0000000000000000000000000000000000000000";

// Words in a commit message that show the commit only changed formatting (spaces, style),
// not what the code does. For example: "Run prettier" or "Fix lint warnings".
const FORMATTING_COMMIT_PATTERN = /\b(prettier|eslint|lint|linting|reformat|reformatted|formatting|format code|whitespace|indentation|code style)\b/i;

// The most formatting commits we skip for one line, so we never ask git forever.
const MAXIMUM_COMMITS_TO_SKIP = 5;


// Finds out who changed one line of a file, when, and the commit message.
// Commits that only changed formatting are skipped, so we find the commit that really wrote the line.
// "fileText" is the file's text as it is in the editor right now (including unsaved changes).
// Gives back null if there is no git history for it.
async function findWhoChangedThisLine(filePath, lineNumber, fileText) {
  const skippedCommits = [];

  // This loop always ends: every round either returns, or adds one commit to skippedCommits (at most 5).
  while (true) {
    const lineInfo = await askGitBlame(filePath, lineNumber, fileText, skippedCommits);

    // No history, or a new line: there is nothing to skip.
    if (lineInfo === null || lineInfo.isNotCommittedYet) {
      return lineInfo;
    }

    const onlyChangedFormatting = FORMATTING_COMMIT_PATTERN.test(lineInfo.summary);

    // A real change (or we have already skipped the maximum): this is our answer.
    if (!onlyChangedFormatting || skippedCommits.length === MAXIMUM_COMMITS_TO_SKIP) {
      lineInfo.skippedCommits = skippedCommits;
      return lineInfo;
    }

    // Only formatting: remember it, and ask git again while ignoring this commit.
    skippedCommits.push(lineInfo);
  }
}


// Runs git blame once for one line, ignoring the given commits.
// Gives back null if git could not answer.
async function askGitBlame(filePath, lineNumber, fileText, commitsToIgnore) {
  const folder = path.dirname(filePath);    // for example: C:\project\src
  const fileName = path.basename(filePath); // for example: app.js

  // The words we give git. "-w" means: ignore changes that only added or removed spaces.
  const gitWords = ["blame", "--porcelain", "-w", "-L", `${lineNumber},${lineNumber}`];

  // "--ignore-rev" means: pretend this commit never happened, and look further back.
  for (const commit of commitsToIgnore) {
    gitWords.push("--ignore-rev", commit.commitId);
  }

  // "--contents -" means: use the text we send (the editor's text), not the saved file.
  if (fileText !== undefined) {
    gitWords.push("--contents", "-");
  }

  gitWords.push("--", fileName);

  let gitAnswer;

  try {
    const runningGit = runProgram("git", gitWords, { cwd: folder });

    // Send the editor's text to git, then tell git there is nothing more to read.
    if (fileText !== undefined) {
      runningGit.child.stdin.end(fileText);
    }

    const result = await runningGit;
    gitAnswer = result.stdout;
  } catch (error) {
    // git failed. For example: the file is not in a git project, or git is not installed.
    return null;
  }

  const lines = gitAnswer.split("\n");

  // The first word of git's answer is the commit ID.
  const commitId = lines[0].split(" ")[0];

  if (commitId === NOT_COMMITTED_YET_ID) {
    return { isNotCommittedYet: true };
  }

  const author = findValue(lines, "author");
  const timeInSeconds = Number(findValue(lines, "author-time"));
  const summary = findValue(lines, "summary");

  return {
    author: author,
    date: turnIntoReadableDate(timeInSeconds),
    summary: summary,
    commitId: commitId,
    shortCommitId: commitId.substring(0, 7),
    isNotCommittedYet: false,
  };
}


// Finds which GitHub project a file belongs to, using the address the project pushes to ("origin").
// Gives back something like { owner: "microsoft", name: "vscode" }, or null if it is not on GitHub.
async function findGitHubRepo(filePath) {
  const folder = path.dirname(filePath);

  let remoteAddress;

  try {
    const result = await runProgram("git", ["remote", "get-url", "origin"], { cwd: folder });
    remoteAddress = result.stdout.trim();
  } catch (error) {
    // Not a git project, or the project has no "origin" address.
    return null;
  }

  // The address usually looks like one of these:
  //   https://github.com/microsoft/vscode.git
  //   git@github.com:microsoft/vscode.git
  if (!remoteAddress.includes("github.com")) {
    return null;
  }

  const afterGitHub = remoteAddress.split("github.com")[1]; // "/microsoft/vscode.git" or ":microsoft/vscode.git"
  const parts = afterGitHub.substring(1).split("/");        // ["microsoft", "vscode.git"]

  if (parts.length < 2) {
    return null;
  }

  const owner = parts[0];
  let name = parts[1];

  if (name.endsWith(".git")) {
    name = name.substring(0, name.length - 4); // remove the last 4 characters: ".git"
  }

  return { owner: owner, name: name };
}


// git gives lines like "author Amit Sharma".
// This finds the line that starts with the label and gives back the rest ("Amit Sharma").
function findValue(lines, label) {
  for (const line of lines) {
    if (line.startsWith(label + " ")) {
      return line.substring(label.length + 1);
    }
  }
  return "";
}


// git gives the time as seconds since 1 January 1970 (for example: 1710000000).
// This turns it into a readable date like "12 Mar 2025".
function turnIntoReadableDate(timeInSeconds) {
  const date = new Date(timeInSeconds * 1000); // JavaScript wants milliseconds, not seconds
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}


// Share these two functions so extension.js can use them.
module.exports = { findWhoChangedThisLine, findGitHubRepo };
