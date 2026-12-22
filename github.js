// github.js
// Everything Backstory needs from GitHub lives in this file.
// Given a commit, it finds the pull request (PR) that brought that commit into the project.

const GITHUB_API_ADDRESS = "https://api.github.com";

// Answers we already got from GitHub, saved by commit ID.
// GitHub limits how many questions we can ask per hour, so we never ask the same thing twice.
const rememberedAnswers = new Map();


// Finds the pull request that contains this commit.
// "repo" looks like { owner: "microsoft", name: "vscode" }.
// Gives back null if there is no pull request, or if GitHub could not be reached.
async function findPullRequestForCommit(repo, commitId, token) {
  if (rememberedAnswers.has(commitId)) {
    return rememberedAnswers.get(commitId);
  }

  const address = `${GITHUB_API_ADDRESS}/repos/${repo.owner}/${repo.name}/commits/${commitId}/pulls`;
  const pullRequests = await askGitHub(address, token);

  // GitHub could not be reached. Don't remember this, so we can try again next time.
  if (pullRequests === null) {
    return null;
  }

  // GitHub answered, but this commit was never part of a pull request.
  if (pullRequests.length === 0) {
    rememberedAnswers.set(commitId, null);
    return null;
  }

  const pullRequest = pullRequests[0];
  const reviewComments = await findReviewComments(repo, pullRequest.number, token);

  const answer = {
    number: pullRequest.number,
    title: pullRequest.title,
    author: pullRequest.user.login,
    description: shortenText(pullRequest.body, 300),
    link: pullRequest.html_url,
    branchName: pullRequest.head.ref,
    reviewComments: reviewComments,
  };

  rememberedAnswers.set(commitId, answer);
  return answer;
}


// Gets up to 3 comments that reviewers wrote on the pull request's code.
async function findReviewComments(repo, pullRequestNumber, token) {
  const address = `${GITHUB_API_ADDRESS}/repos/${repo.owner}/${repo.name}/pulls/${pullRequestNumber}/comments`;
  const comments = await askGitHub(address, token);

  if (comments === null) {
    return [];
  }

  const shortComments = [];

  for (const comment of comments.slice(0, 3)) {
    shortComments.push({
      author: comment.user.login,
      text: shortenText(comment.body, 150),
    });
  }

  return shortComments;
}


// Sends one question to GitHub and gives back GitHub's answer.
// Gives back null if something goes wrong (no internet, wrong token, private project without a token...).
async function askGitHub(address, token) {
  const headers = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "Backstory-VSCode-Extension",
  };

  // A token is only needed for private projects (it also raises GitHub's hourly limit).
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  try {
    const response = await fetch(address, { headers: headers });

    if (!response.ok) {
      console.log(`Backstory: GitHub answered with status ${response.status} for ${address}`);
      return null;
    }

    return await response.json();
  } catch (error) {
    console.log("Backstory: could not reach GitHub.", error.message);
    return null;
  }
}


// Cuts long text down to a maximum length and adds "..." at the end.
function shortenText(text, maximumLength) {
  if (!text) {
    return "";
  }

  if (text.length <= maximumLength) {
    return text;
  }

  return text.substring(0, maximumLength) + "...";
}


// Share findPullRequestForCommit so extension.js can use it.
module.exports = { findPullRequestForCommit };
