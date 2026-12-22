// slack.js
// Everything Backstory needs from Slack lives in this file.
// It searches Slack for messages that mention a Jira ticket or a pull request,
// because the real discussion about why code was written often happens in chat.

// Slack's web address for its API (the part of Slack that programs talk to).
const SLACK_ADDRESS = "https://slack.com/api";

// The most messages we show for one line, so the popup stays short.
const MAXIMUM_MESSAGES = 3;

// Answers we already got from Slack, saved by search word, so we never ask twice.
const rememberedSearches = new Map();


// Searches Slack for each search word, for example: ["PAY-231", "github.com/shop/app/pull/482"].
// Gives back up to 3 messages, newest first, without duplicates.
// Gives back an empty list if nothing was found or Slack could not be reached.
async function findSlackMessages(token, searchWords) {
  const allMessages = [];
  const addedLinks = [];

  for (const searchWord of searchWords) {
    const messages = await searchSlack(token, searchWord);

    for (const message of messages) {
      // The same message can mention both the ticket and the PR. Keep it only once.
      if (!addedLinks.includes(message.link)) {
        addedLinks.push(message.link);
        allMessages.push(message);
      }
    }
  }

  // Put the newest messages first.
  allMessages.sort((first, second) => second.timeInSeconds - first.timeInSeconds);

  return allMessages.slice(0, MAXIMUM_MESSAGES);
}


// Asks Slack for messages containing one search word.
// Gives back a list of messages (maybe empty).
async function searchSlack(token, searchWord) {
  if (rememberedSearches.has(searchWord)) {
    return rememberedSearches.get(searchWord);
  }

  // The quotes ask Slack for this exact text.
  // encodeURIComponent makes the text safe to put inside a web address (spaces, slashes, quotes...).
  const query = encodeURIComponent(`"${searchWord}"`);
  const address = `${SLACK_ADDRESS}/search.messages?query=${query}&count=10&sort=timestamp`;

  let answer;

  try {
    const response = await fetch(address, {
      headers: { "Authorization": `Bearer ${token}` },
    });
    answer = await response.json();
  } catch (error) {
    console.log("Backstory: could not reach Slack.", error.message);
    return [];
  }

  // Slack always answers with "ok". When it is false, "error" says why, for example "invalid_auth".
  if (!answer.ok) {
    console.log(`Backstory: Slack said: ${answer.error}`);
    return [];
  }

  const messages = [];

  for (const match of answer.messages.matches) {
    // Skip private chats between people (direct messages), so they never appear in a popup
    // that someone else might see on the screen. Only channel messages are shown.
    if (match.channel.is_im || match.channel.is_mpim) {
      continue;
    }

    const timeInSeconds = Number(match.ts); // Slack's time, in seconds, like "1741769405.000200"

    messages.push({
      author: match.username || "someone",
      text: shortenText(tidySlackText(match.text), 200),
      channel: match.channel.name,
      date: turnIntoReadableDate(timeInSeconds),
      timeInSeconds: timeInSeconds,
      link: match.permalink,
    });
  }

  rememberedSearches.set(searchWord, messages);
  return messages;
}


// Slack writes links and mentions in a special form, for example:
// <https://github.com/shop/app/pull/482|PR 482> and <@U024BE7LH>.
// This turns them into normal readable text, all on one line.
function tidySlackText(text) {
  let tidyText = text;

  tidyText = tidyText.replace(/<([^|>]+)\|([^>]+)>/g, "$2"); // <link|label>  becomes  label
  tidyText = tidyText.replace(/<@[A-Z0-9]+>/g, "@someone");  // <@U024BE7LH>  becomes  @someone
  tidyText = tidyText.replace(/<([^>]+)>/g, "$1");           // <link>        becomes  link
  tidyText = tidyText.replace(/\s+/g, " ");                  // line breaks and double spaces become one space

  return tidyText.trim();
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


// Turns seconds into a readable date, for example: "12 Mar 2025".
function turnIntoReadableDate(timeInSeconds) {
  const date = new Date(timeInSeconds * 1000); // JavaScript wants milliseconds, not seconds
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}


// Share this function so extension.js can use it.
module.exports = { findSlackMessages };
