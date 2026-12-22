// ai.js
// Everything Backstory needs from the AI lives in this file.
// It asks a free AI model, running on this computer with Ollama, to explain why a line of code exists.

// Node's built-in tool for talking to web servers. Used to talk to Ollama (see askOllama).
const http = require("http");

// Ollama runs a small web server on this computer. This is its address.
// We write 127.0.0.1 instead of "localhost": on some computers "localhost" first means the newer
// address ::1, where Ollama is not listening, and the request can get stuck.
const OLLAMA_ADDRESS = "http://127.0.0.1:11434";

// The longest we wait for the AI: 3 minutes. On a slow laptop the first answer can take a while,
// but we never want "Backstory is thinking..." to stay on the screen forever.
const MAXIMUM_WAIT_IN_MILLISECONDS = 3 * 60 * 1000;

// The name under which all summaries are saved, as one object: { commitId: summary, ... }.
const STORAGE_NAME = "aiSummaries";

// VS Code's permanent storage for this extension. Unlike normal variables, it keeps its data
// after VS Code is closed. extension.js gives it to us when Backstory starts (see useStorage).
let permanentStorage = null;


// Called once by extension.js when Backstory starts, to give us VS Code's permanent storage.
function useStorage(storage) {
  permanentStorage = storage;
}


// Asks the AI to explain why the code exists, using everything Backstory found ("evidence").
// Making a summary takes several seconds, so it is saved and never made twice for the same commit.
// Gives back the explanation as text, or null if the AI could not be reached.
async function explainWhyCodeExists(evidence, modelName) {
  const savedSummary = getRememberedSummary(evidence.commitId);

  if (savedSummary !== null) {
    return savedSummary;
  }

  const instructions = writeInstructions(evidence);
  const summary = await askOllama(instructions, modelName);

  // Only save real answers. If the AI could not be reached, we try again next time.
  if (summary !== null) {
    await rememberSummary(evidence.commitId, summary);
  }

  return summary;
}


// Asks the AI a follow-up question about the line, for example "Can I remove this check?".
// It uses the same evidence as the summary. Answers are not saved, because every question is different.
// Gives back the answer as text, or null if the AI could not be reached.
async function answerQuestion(evidence, question, modelName) {
  const instructions = writeQuestionInstructions(evidence, question);
  return await askOllama(instructions, modelName);
}


// Sends instructions to the AI running in Ollama, and waits for its answer.
// Gives back the answer as text, or null if the AI could not be reached.
// It uses Node's "http" module instead of fetch: inside VS Code, fetch is replaced by VS Code's own
// version, and on some computers its requests never reached Ollama.
function askOllama(instructions, modelName) {
  const requestBody = JSON.stringify({
    model: modelName,
    prompt: instructions,
    stream: false,                    // give us the whole answer at once
    options: { temperature: 0.2 },    // low = stick to the facts, high = more creative
  });

  // A Promise is a "promise of an answer later". We call resolve(...) when the answer is ready,
  // and "await askOllama(...)" waits until then.
  return new Promise((resolve) => {
    const request = http.request(`${OLLAMA_ADDRESS}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      timeout: MAXIMUM_WAIT_IN_MILLISECONDS,
    }, (response) => {
      // The answer arrives in pieces. Collect them all into one text.
      let answerText = "";
      response.setEncoding("utf8");
      response.on("data", (piece) => {
        answerText = answerText + piece;
      });

      // All pieces have arrived.
      response.on("end", () => {
        if (response.statusCode !== 200) {
          console.log(`Backstory: Ollama answered with status ${response.statusCode}`);
          resolve(null);
          return;
        }

        // If the answer is not the JSON we expect, give back null instead of crashing.
        try {
          const answer = JSON.parse(answerText);
          resolve(answer.response.trim());
        } catch (error) {
          console.log("Backstory: Ollama's answer could not be read.");
          resolve(null);
        }
      });
    });

    // No answer in time: stop the request. This also triggers the "error" part below.
    request.on("timeout", () => {
      request.destroy(new Error("the AI took longer than 3 minutes, so we stopped waiting"));
    });

    // Ollama is not running, or the request was stopped.
    request.on("error", (error) => {
      console.log("Backstory: could not get an answer from Ollama:", error.message);
      resolve(null);
    });

    // Send our instructions, and tell Ollama that this is everything.
    request.end(requestBody);
  });
}


// Gives back a summary we already made for this commit, or null if there is none yet.
// The hover popup uses this, because it must stay fast and cannot wait for the AI.
function getRememberedSummary(commitId) {
  const allSummaries = readAllSummaries();

  if (allSummaries[commitId] !== undefined) {
    return allSummaries[commitId];
  }

  return null;
}


// Saves one new summary in the permanent storage, next to the ones saved before.
async function rememberSummary(commitId, summary) {
  // Without storage (it was never given to us), there is nowhere to save it.
  if (permanentStorage === null) {
    return;
  }

  const allSummaries = readAllSummaries();
  allSummaries[commitId] = summary;

  await permanentStorage.update(STORAGE_NAME, allSummaries);
}


// Reads all saved summaries from the permanent storage, as one object.
// Gives back an empty object {} if nothing was saved yet.
function readAllSummaries() {
  if (permanentStorage === null) {
    return {};
  }

  // The { ...  } makes a copy, so we change our own copy and not VS Code's original.
  return { ...permanentStorage.get(STORAGE_NAME, {}) };
}


// Writes the instructions (the "prompt") for the summary: what we want, plus all the evidence.
function writeInstructions(evidence) {
  const lines = [];

  lines.push("You help a software developer understand why a line of code exists.");
  lines.push("Using ONLY the information below, explain in 2 or 3 short sentences why this code was written.");
  lines.push("If the information does not say why, clearly say that the reason is not recorded. Do not guess.");
  lines.push("");
  addEvidence(lines, evidence);

  // Put all the lines together, one under the other.
  return lines.join("\n");
}


// Writes the instructions (the "prompt") for a follow-up question: the same evidence, then the question.
function writeQuestionInstructions(evidence, question) {
  const lines = [];

  lines.push("You help a software developer understand a line of code and its history.");
  lines.push("Using ONLY the information below, answer the developer's question in a few short sentences.");
  lines.push("If the information does not contain the answer, clearly say that it is not recorded. Do not guess.");
  lines.push("");
  addEvidence(lines, evidence);
  lines.push("");
  lines.push(`The developer's question: ${question}`);

  return lines.join("\n");
}


// Adds all the evidence (the line, the commit, the PR, the tickets, the Slack messages) to the list of lines.
// Both kinds of instructions use it, so the AI always gets the same facts.
function addEvidence(lines, evidence) {
  lines.push(`The line of code: ${evidence.lineOfCode}`);
  lines.push(`Commit message: ${evidence.commitMessage}`);
  lines.push(`Changed by: ${evidence.commitAuthor} on ${evidence.commitDate}`);

  if (evidence.pullRequest !== null) {
    lines.push(`Pull request title: ${evidence.pullRequest.title}`);
    lines.push(`Pull request description: ${evidence.pullRequest.description}`);

    for (const comment of evidence.pullRequest.reviewComments) {
      lines.push(`Review comment by ${comment.author}: ${comment.text}`);
    }
  }

  for (const ticket of evidence.tickets) {
    lines.push(`Jira ticket ${ticket.id} (${ticket.type}): ${ticket.title}. ${ticket.description}`);
  }

  for (const message of evidence.slackMessages) {
    lines.push(`Slack message by ${message.author} in #${message.channel} (${message.date}): ${message.text}`);
  }
}


// Share these four functions so extension.js can use them.
module.exports = { useStorage, explainWhyCodeExists, answerQuestion, getRememberedSummary };
